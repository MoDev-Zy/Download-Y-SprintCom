package ph.sprint.intercom;

import android.Manifest;
import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ObjectAnimator;
import android.animation.PropertyValuesHolder;
import android.animation.ValueAnimator;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.MutableContextWrapper;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.VolumeProvider;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.animation.OvershootInterpolator;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.TextView;

/** Floating "chat head" with the app logo: drag it, tap = open the app, long-press = mic on/off.
 *  The ring color + small badge show the mic state (blue = not in a room, green = live, red = muted). */
public class BubbleService extends Service {
    static BubbleService inst;
    private static final String ACT_MIC = "ph.sprint.intercom.MIC", ACT_EXIT = "ph.sprint.intercom.EXIT";
    static final String JS = "(function(){var r=document.getElementById('room'),t=document.getElementById('talk');"
        + "if(!r||!t||!r.classList.contains('on'))return 'off';return t.classList.contains('live')?'live':'muted'})()";

    private final Handler h = new Handler(Looper.getMainLooper());
    private WindowManager wm;
    private FrameLayout bubble;
    private TextView badge;
    private ImageView logo;
    private ObjectAnimator pulse;
    private PowerManager.WakeLock wl;
    private MediaSession ms;
    private WindowManager.LayoutParams lp;
    private boolean attached;
    private FrameLayout host;        // 1x1 invisible overlay window that keeps the page running while the app is minimised / swiped away
    private boolean hostAttached;
    private LocationManager lm;      // native GPS while the rider is in a room (feeds the page even when the page is hidden)
    private int size;
    private String state = "";

    static void start(Context c) {
        if (inst != null) return;
        boolean mic = c.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        boolean loc = c.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (!mic && !loc) return;
        Intent i = new Intent(c, BubbleService.class);
        if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
    }

    static void refresh() {   // settings changed
        final BubbleService s = inst;
        if (s != null) s.h.post(() -> { s.applyVolumeMode(); });
    }

    // park the page in the background overlay (true) or release that overlay (false)
    static void hostWeb(final boolean on) {
        final BubbleService s = inst;
        if (s != null) s.h.post(() -> { if (on) s.parkWeb(); else s.unparkWeb(); });
    }

    static void show(final boolean on) {
        final BubbleService s = inst;
        if (s != null) s.h.post(() -> s.setShown(on));
    }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        inst = this;
        wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        size = dp(64);
        bubble = new FrameLayout(this);
        bubble.setElevation(dp(6));
        logo = new ImageView(this);
        logo.setImageResource(R.drawable.bubble_logo);   // the app's own logo
        logo.setScaleType(ImageView.ScaleType.FIT_XY);
        int ring = dp(4);
        FrameLayout.LayoutParams ll = new FrameLayout.LayoutParams(size - 2 * ring, size - 2 * ring, Gravity.CENTER);
        bubble.addView(logo, ll);
        badge = new TextView(this);
        badge.setGravity(Gravity.CENTER);
        badge.setTextSize(11);
        badge.setTextColor(Color.WHITE);
        bubble.addView(badge, new FrameLayout.LayoutParams(dp(22), dp(22), Gravity.BOTTOM | Gravity.END));
        lp = new WindowManager.LayoutParams(size, size,
            Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.START;
        DisplayMetrics dm = getResources().getDisplayMetrics();
        lp.x = dm.widthPixels - size;
        lp.y = dm.heightPixels / 3;
        paint("off");
        bubble.setOnTouchListener(touch);
    }

    @Override public int onStartCommand(Intent intent, int flags, int id) {
        String act = intent != null ? intent.getAction() : null;
        if (ACT_MIC.equals(act)) { toggleMic(); return START_NOT_STICKY; }          // notification button
        if (ACT_EXIT.equals(act)) {                                                  // notification button
            MainActivity.exitApp();                                                  // sends "leave", closes the page + task
            stopSelf();
            return START_NOT_STICKY;
        }
        startFg();
        if (ms == null) startMedia();
        if (wl == null) {   // keep the CPU awake so voice does not cut out when the screen is off
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "sprint:intercom");
            wl.setReferenceCounted(false);
            wl.acquire(12 * 60 * 60 * 1000L);
        }
        h.removeCallbacks(poll);
        h.post(poll);
        return START_NOT_STICKY;
    }

    @Override public void onDestroy() {
        h.removeCallbacksAndMessages(null);
        stopPulse();
        if (ms != null) { ms.setActive(false); ms.release(); ms = null; }
        if (wl != null && wl.isHeld()) wl.release();
        stopGps();
        unparkWeb();
        setShown(false);
        inst = null;
        super.onDestroy();
    }

    private void startFg() {
        String ch = "sprint_bubble";
        if (Build.VERSION.SDK_INT >= 26) {
            ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).createNotificationChannel(
                new NotificationChannel(ch, "Y-SprintCom", NotificationManager.IMPORTANCE_LOW));
        }
        PendingIntent pi = PendingIntent.getActivity(this, 0,
            new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder nb = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, ch) : new Notification.Builder(this);
        Notification n = nb.setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("Y-SprintCom")
            .setContentText("Intercom is running - tap to open")
            .setColor(0xFF063B9B)
            .addAction(android.R.drawable.ic_btn_speak_now, "Mic on/off", svc(ACT_MIC, 1))
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Exit", svc(ACT_EXIT, 2))
            .addAction(android.R.drawable.ic_menu_preferences, "Settings", PendingIntent.getActivity(this, 3,
                new Intent(this, MainActivity.class).setAction(MainActivity.ACT_SETTINGS)
                    .addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
            .setContentIntent(pi).setOngoing(true).build();
        int type = 0;
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
            type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED)
            type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION;
        if (Build.VERSION.SDK_INT >= 29) startForeground(1, n, type); else startForeground(1, n);
    }

    // Bluetooth helmet headset / earphone button (play-pause, hook) = mic on/off
    @SuppressWarnings("deprecation")
    private void startMedia() {
        try {
            ms = new MediaSession(this, "SprintIntercom");
            ms.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
            ms.setCallback(new MediaSession.Callback() {
                @Override public boolean onMediaButtonEvent(Intent i) {
                    KeyEvent e = i.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
                    if (e == null) return false;
                    int k = e.getKeyCode();
                    boolean mine = k == KeyEvent.KEYCODE_HEADSETHOOK || k == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
                        || k == KeyEvent.KEYCODE_MEDIA_PLAY || k == KeyEvent.KEYCODE_MEDIA_PAUSE;
                    if (mine && e.getAction() == KeyEvent.ACTION_DOWN && e.getRepeatCount() == 0) {
                        bubble.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
                        toggleMic();
                    }
                    return mine;
                }
            });
            ms.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE)
                .setState(PlaybackState.STATE_PLAYING, 0, 1f).build());
            ms.setActive(true);
            applyVolumeMode();
        } catch (Exception e) { ms = null; }
    }

    // optional: volume buttons toggle the mic while the session is the active one (then they no longer change the volume)
    private void applyVolumeMode() {
        if (ms == null) return;
        try {
            if (getSharedPreferences("sprint", MODE_PRIVATE).getBoolean("volPtt", false)) {
                ms.setPlaybackToRemote(new VolumeProvider(VolumeProvider.VOLUME_CONTROL_RELATIVE, 3, 1) {
                    @Override public void onAdjustVolume(int direction) { if (direction != 0 && MainActivity.inRoomNow) MainActivity.toggleMic(); }
                });
            } else {
                ms.setPlaybackToLocal(new AudioAttributes.Builder().setLegacyStreamType(AudioManager.STREAM_MUSIC).build());
            }
        } catch (Exception e) { }
    }

    private PendingIntent svc(String action, int code) {
        return PendingIntent.getService(this, code, new Intent(this, BubbleService.class).setAction(action),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    // green ring "breathes" while the mic is live
    private void startPulse() {
        if (pulse == null) {
            pulse = ObjectAnimator.ofPropertyValuesHolder(logo,
                PropertyValuesHolder.ofFloat(View.SCALE_X, 1f, 1.07f),
                PropertyValuesHolder.ofFloat(View.SCALE_Y, 1f, 1.07f));
            pulse.setDuration(700);
            pulse.setRepeatCount(ObjectAnimator.INFINITE);
            pulse.setRepeatMode(ObjectAnimator.REVERSE);
        }
        if (!pulse.isStarted()) pulse.start();
    }

    private void stopPulse() {
        if (pulse != null) pulse.cancel();
        if (logo != null) { logo.setScaleX(1f); logo.setScaleY(1f); }
    }

    // every 1.5 s: ask the page whether the mic is live / muted / not in a room, and recolor the bubble
    private final Runnable poll = new Runnable() {
        @Override public void run() {
            if (attached && MainActivity.web != null) {
                MainActivity.web.evaluateJavascript(JS, v -> { if (v != null) paint(v.replace("\"", "")); });
            }
            if (MainActivity.inRoomNow) startGps(); else stopGps();   // GPS only while riding (in a room)
            h.postDelayed(this, 1500);
        }
    };

    private void paint(String st) {
        if (st.equals(state)) return;
        state = st;
        boolean inRoom = st.equals("live") || st.equals("muted");
        MainActivity.inRoomNow = inRoom;
        int col = st.equals("live") ? 0xFF1DB954 : st.equals("muted") ? 0xFFE8112D : 0xFF063B9B;
        GradientDrawable ringBg = new GradientDrawable();   // colored ring around the logo
        ringBg.setShape(GradientDrawable.OVAL);
        ringBg.setColor(col);
        bubble.setBackground(ringBg);
        if (st.equals("live")) startPulse(); else stopPulse();
        if (inRoom) {
            GradientDrawable b = new GradientDrawable();
            b.setShape(GradientDrawable.OVAL);
            b.setColor(col);
            b.setStroke(dp(2), Color.WHITE);
            badge.setBackground(b);
            badge.setText(st.equals("muted") ? "\uD83D\uDD07" : "\uD83C\uDF99\uFE0F");
            badge.setVisibility(View.VISIBLE);
        } else {
            badge.setVisibility(View.GONE);
        }
    }

    // While the app is minimised / swiped away the page lives in a 1x1 overlay window instead of the Activity.
    // A WebView whose window is visible is not treated as a hidden tab, so its mic, GPS and timers are not paused or throttled.
    private void parkWeb() {
        final WebView w = MainActivity.web;
        if (w == null || hostAttached || !Settings.canDrawOverlays(this)) return;
        try {
            if (w.getParent() instanceof ViewGroup) ((ViewGroup) w.getParent()).removeView(w);
            if (w.getContext() instanceof MutableContextWrapper) ((MutableContextWrapper) w.getContext()).setBaseContext(getApplicationContext());
            if (host == null) host = new FrameLayout(this);
            host.addView(w, new FrameLayout.LayoutParams(1, 1));
            WindowManager.LayoutParams p = new WindowManager.LayoutParams(1, 1,
                Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE, PixelFormat.TRANSLUCENT);
            p.gravity = Gravity.TOP | Gravity.START;
            wm.addView(host, p);
            hostAttached = true;
            w.onResume();
            w.resumeTimers();
        } catch (Exception e) {
            try { host.removeAllViews(); } catch (Exception e2) { }   // the Activity takes the page back when it opens again
        }
    }

    private void unparkWeb() {
        if (host == null) return;
        final WebView w = MainActivity.web;
        try { if (w != null && w.getParent() == host) host.removeView(w); } catch (Exception e) { }
        if (hostAttached) { try { wm.removeView(host); } catch (Exception e) { } hostAttached = false; }
    }

    // Real GPS fixes from Android itself. The page ignores them while its own browser GPS is delivering,
    // and takes over seamlessly when the browser pauses GPS (page hidden, tab frozen).
    private final LocationListener gps = new LocationListener() {
        @Override public void onLocationChanged(Location l) {
            final WebView w = MainActivity.web;
            if (w == null) return;
            String js = String.format(java.util.Locale.US, "window.nativeFix&&nativeFix(%.7f,%.7f,%.1f,%.2f,%.1f,%.1f,%d)",
                l.getLatitude(), l.getLongitude(),
                l.hasAccuracy() ? l.getAccuracy() : Double.NaN,
                l.hasSpeed() ? l.getSpeed() : Double.NaN,
                l.hasBearing() ? l.getBearing() : Double.NaN,
                l.hasAltitude() ? l.getAltitude() : Double.NaN,
                l.getTime());
            w.evaluateJavascript(js, null);
        }
        @Override public void onStatusChanged(String provider, int status, Bundle extras) { }
        @Override public void onProviderEnabled(String provider) { }
        @Override public void onProviderDisabled(String provider) { }
    };

    private void startGps() {
        if (lm != null || checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) return;
        try {
            LocationManager m = (LocationManager) getSystemService(LOCATION_SERVICE);
            m.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, gps, Looper.getMainLooper());
            lm = m;
        } catch (Exception e) { lm = null; }   // no permission yet / no GPS provider: the page's own GPS still works
    }

    private void stopGps() {
        if (lm == null) return;
        try { lm.removeUpdates(gps); } catch (Exception e) { }
        lm = null;
    }

    private void setShown(boolean on) {
        if (on && !attached && Settings.canDrawOverlays(this)) {
            try {
                wm.addView(bubble, lp);
                attached = true;
                bubble.setScaleX(0f); bubble.setScaleY(0f);   // pop-in
                bubble.animate().scaleX(1f).scaleY(1f).setDuration(280).setInterpolator(new OvershootInterpolator()).start();
            } catch (Exception e) { }
        } else if (!on && attached) {
            try { wm.removeView(bubble); } catch (Exception e) { }
            attached = false;
        }
    }

    private void openApp() {
        startActivity(new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP));
    }

    private void toggleMic() {
        MainActivity.toggleMic();
    }

    private int dp(int v) { return (int) (v * getResources().getDisplayMetrics().density + 0.5f); }

    private final View.OnTouchListener touch = new View.OnTouchListener() {
        float downX, downY;
        int startX, startY;
        boolean moved, longDone;
        final Runnable longPress = () -> {
            longDone = true;
            bubble.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
            toggleMic();
        };

        @Override public boolean onTouch(View v, MotionEvent e) {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    startX = lp.x; startY = lp.y;
                    downX = e.getRawX(); downY = e.getRawY();
                    moved = false; longDone = false;
                    h.postDelayed(longPress, 600);
                    return true;
                case MotionEvent.ACTION_MOVE: {
                    float mx = e.getRawX() - downX, my = e.getRawY() - downY;
                    if (!moved && Math.hypot(mx, my) > dp(8)) { moved = true; h.removeCallbacks(longPress); }
                    if (moved) {
                        lp.x = (int) (startX + mx);
                        lp.y = (int) (startY + my);
                        try { wm.updateViewLayout(bubble, lp); } catch (Exception ex) { }
                    }
                    return true;
                }
                case MotionEvent.ACTION_UP: {
                    h.removeCallbacks(longPress);
                    if (moved) {   // snap to the nearest side edge
                        DisplayMetrics dm = getResources().getDisplayMetrics();
                        final int tx = (lp.x + size / 2 < dm.widthPixels / 2) ? 0 : dm.widthPixels - size;
                        lp.y = Math.max(0, Math.min(lp.y, dm.heightPixels - size));
                        ValueAnimator va = ValueAnimator.ofInt(lp.x, tx);   // smooth glide to the edge
                        va.setDuration(220);
                        va.addUpdateListener(a -> {
                            lp.x = (Integer) a.getAnimatedValue();
                            try { wm.updateViewLayout(bubble, lp); } catch (Exception ex) { }
                        });
                        va.addListener(new AnimatorListenerAdapter() {
                            @Override public void onAnimationEnd(Animator an) {
                                lp.x = tx;
                                try { wm.updateViewLayout(bubble, lp); } catch (Exception ex) { }
                            }
                        });
                        va.start();
                    } else if (!longDone) {
                        openApp();
                    }
                    return true;
                }
                case MotionEvent.ACTION_CANCEL:
                    h.removeCallbacks(longPress);
                    return true;
            }
            return false;
        }
    };
}
