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
import android.content.res.ColorStateList;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Outline;
import android.graphics.Typeface;
import android.graphics.PixelFormat;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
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
import android.os.SystemClock;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewOutlineProvider;
import android.view.WindowManager;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.OvershootInterpolator;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.WebView;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Messenger-style floating "chat head" with the app logo.
 *  Drag it (it springs to the nearest edge), drop it on the X to hide it. Tap = the whole app opens in a floating window
 *  next to the head (not full screen); tap the head again, the "-" button or outside the window to fold it back.
 *  The "\u22EE" button in the window's title bar opens a dropdown: full screen, mute/unmute, fold, hide head, close app.
 *  Long-press = mic on/off. The ring color + small badge show the mic state (blue = not in a room, green = live, red = muted);
 *  the red badge on top shows unread group-chat messages. */
public class BubbleService extends Service {
    static BubbleService inst;
    private static final String ACT_MIC = "ph.sprint.intercom.MIC", ACT_EXIT = "ph.sprint.intercom.EXIT";
    static final String JS = "(function(){var r=document.getElementById('room'),t=document.getElementById('talk');"
        + "if(!r||!t||!r.classList.contains('on'))return 'off';return t.classList.contains('live')?'live':'muted'})()";
    static final String JS_BOTH = "(function(){var s='off';try{var r=document.getElementById('room'),t=document.getElementById('talk');"
        + "if(r&&t&&r.classList.contains('on'))s=t.classList.contains('live')?'live':'muted'}catch(e){}"
        + "var u=0;try{u=chat.unread|0}catch(e){}return s+'|'+u})()";
    static final String JS_UNREAD = "(function(){try{return chat.unread|0}catch(e){return 0}})()";

    private final Handler h = new Handler(Looper.getMainLooper());
    private WindowManager wm;
    private FrameLayout bubble;
    private StatusBadge badge;          // mic state badge (vector drawn, no emoji)
    private ImageView logo;
    private FrameLayout head;           // the round head: colored status ring + logo
    private View ripple;                // soft ring that expands while the mic is live
    private ObjectAnimator pulse;
    private View winDot;                // status dot in the window title bar
    private View menuView;              // dropdown menu of the floating window
    private boolean confirmExit;
    private PowerManager.WakeLock wl;
    private MediaSession ms;
    private WindowManager.LayoutParams lp;
    private boolean attached;
    private FrameLayout host;        // 1x1 invisible overlay window that keeps the page running while the app is minimised / swiped away
    private boolean hostAttached;
    private LocationManager lm;      // native GPS while the rider is in a room (feeds the page even when the page is hidden)
    private int size;
    private String state = "";
    private TextView unreadBadge;
    private int unread;
    private boolean winOn;                  // the app is open in the floating window
    private LinearLayout winHead;           // little title bar of that window
    private WindowManager.LayoutParams hlp; // layout of the host window: 1x1 when folded, the floating window when open
    private int preX, preY;                 // where the head was before the window opened
    private long winClosedAt;
    private boolean pendingWin;
    private FrameLayout target;                 // "X" drop zone shown while dragging the head
    private WindowManager.LayoutParams tlp;
    private boolean targetOn;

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

    // the next time the page is parked (app sent to the background), also open the floating window
    static void openWindowOnPark() {
        final BubbleService s = inst;
        if (s == null) return;
        s.h.post(() -> {
            s.pendingWin = true;
            if (s.hostAttached && !s.winOn)   // the page is already parked (app was running): open the window now
                s.h.postDelayed(() -> { if (s.attached && s.hostAttached && !s.winOn) { s.pendingWin = false; s.expandWin(); } }, 150);
        });
    }

    // alert() / confirm() / prompt() of the page. Inside the floating window the page lives in an overlay window, where the
    // WebView's default dialog cannot open (no Activity token) and confirm() would silently answer "cancel".
    // Returns true when handled here; false = the Activity shows the normal dialog.
    static boolean jsDialog(final String msg, final String def, final boolean confirm, final boolean prompt, final JsResult r) {
        final BubbleService s = inst;
        if (s == null || !s.hostAttached || MainActivity.web == null || MainActivity.web.getParent() != s.host) return false;
        s.h.post(() -> {
            if (s.winOn) s.showJs(msg, def, confirm, prompt, r);
            else { try { r.cancel(); } catch (Exception e) { } }   // folded: nobody can answer
        });
        return true;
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
        size = dp(72);                                   // window = head + room for the live ripple and the badges
        final int headD = dp(58);
        bubble = new FrameLayout(this);
        ripple = new View(this);
        GradientDrawable rg = new GradientDrawable();
        rg.setShape(GradientDrawable.OVAL);
        rg.setColor(Color.TRANSPARENT);
        rg.setStroke(dp(3), 0xFF1DB954);
        ripple.setBackground(rg);
        ripple.setVisibility(View.GONE);
        bubble.addView(ripple, new FrameLayout.LayoutParams(headD, headD, Gravity.CENTER));
        head = new FrameLayout(this);
        head.setElevation(dp(5));
        head.setOutlineProvider(ViewOutlineProvider.BACKGROUND);
        bubble.addView(head, new FrameLayout.LayoutParams(headD, headD, Gravity.CENTER));
        logo = new ImageView(this);
        logo.setImageResource(R.drawable.bubble_logo);   // the app's own logo
        logo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        GradientDrawable lbg = new GradientDrawable();    // white disc behind the logo = clean gap between ring and logo
        lbg.setShape(GradientDrawable.OVAL);
        lbg.setColor(Color.WHITE);
        logo.setBackground(lbg);
        logo.setClipToOutline(true);
        logo.setOutlineProvider(oval());
        int ring = dp(4);
        head.addView(logo, new FrameLayout.LayoutParams(headD - 2 * ring, headD - 2 * ring, Gravity.CENTER));
        badge = new StatusBadge(this);
        badge.setVisibility(View.GONE);
        bubble.addView(badge, new FrameLayout.LayoutParams(dp(20), dp(20), Gravity.BOTTOM | Gravity.END));
        unreadBadge = new TextView(this);          // red unread counter (top-right), like Messenger
        unreadBadge.setGravity(Gravity.CENTER);
        unreadBadge.setTextSize(11);
        unreadBadge.setTextColor(Color.WHITE);
        unreadBadge.setTypeface(null, Typeface.BOLD);
        unreadBadge.setIncludeFontPadding(false);
        unreadBadge.setMinWidth(dp(20));
        unreadBadge.setPadding(dp(5), 0, dp(5), 0);
        unreadBadge.setVisibility(View.GONE);
        GradientDrawable ub = new GradientDrawable();
        ub.setShape(GradientDrawable.RECTANGLE);
        ub.setCornerRadius(dp(10));
        ub.setColor(0xFFE8112D);
        ub.setStroke(dp(2), Color.WHITE);
        unreadBadge.setBackground(ub);
        bubble.addView(unreadBadge, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(20), Gravity.TOP | Gravity.END));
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
        collapseWin(false);
        if (targetOn) { targetOn = false; try { wm.removeView(target); } catch (Exception e) { } }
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

    // soft green ripple expands from the head while the mic is live (GPU-only: scale + alpha, no relayout)
    private void startPulse() {
        if (pulse == null) {
            pulse = ObjectAnimator.ofPropertyValuesHolder(ripple,
                PropertyValuesHolder.ofFloat(View.SCALE_X, 1f, 1.2f),
                PropertyValuesHolder.ofFloat(View.SCALE_Y, 1f, 1.2f),
                PropertyValuesHolder.ofFloat(View.ALPHA, 0.7f, 0f));
            pulse.setDuration(1300);
            pulse.setInterpolator(new DecelerateInterpolator());
            pulse.setRepeatCount(ObjectAnimator.INFINITE);
            pulse.setRepeatMode(ObjectAnimator.RESTART);
        }
        ripple.setVisibility(View.VISIBLE);
        ripple.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        if (!pulse.isStarted()) pulse.start();
    }

    private void stopPulse() {
        if (pulse != null) pulse.cancel();
        if (ripple != null) { ripple.setVisibility(View.GONE); ripple.setLayerType(View.LAYER_TYPE_NONE, null); }
    }

    // every 1.5 s: ask the page whether the mic is live / muted / not in a room, and recolor the bubble
    private final Runnable poll = new Runnable() {
        @Override public void run() {
            readState();
            if (MainActivity.inRoomNow) startGps(); else stopGps();   // GPS only while riding (in a room)
            h.postDelayed(this, (MainActivity.inRoomNow || winOn) ? 1500 : 3000);   // idle (not in a room, folded): check less often
        }
    };

    private void paint(String st) {
        if (st.equals(state)) return;
        state = st;
        boolean inRoom = st.equals("live") || st.equals("muted");
        MainActivity.inRoomNow = inRoom;
        int col = st.equals("live") ? 0xFF1DB954 : st.equals("muted") ? 0xFFE8112D : 0xFF063B9B;
        GradientDrawable ringBg = new GradientDrawable();   // colored status ring around the logo
        ringBg.setShape(GradientDrawable.OVAL);
        ringBg.setColor(col);
        ringBg.setStroke(dp(2), Color.WHITE);
        head.setBackground(ringBg);
        try { ((GradientDrawable) ripple.getBackground()).setStroke(dp(3), col); } catch (Exception e) { }
        if (st.equals("live")) startPulse(); else stopPulse();
        if (inRoom) {
            badge.set(st.equals("muted"), col);
            badge.setVisibility(View.VISIBLE);
        } else {
            badge.setVisibility(View.GONE);
        }
        if (winDot != null) paintDot();
    }

    private void paintDot() {
        int col = state.equals("live") ? 0xFF1DB954 : state.equals("muted") ? 0xFFFF4D63 : 0xFF8FB0FF;
        GradientDrawable d = new GradientDrawable();
        d.setShape(GradientDrawable.OVAL);
        d.setColor(col);
        d.setStroke(dp(1), 0x66FFFFFF);
        winDot.setBackground(d);
    }

    private ViewOutlineProvider oval() {
        return new ViewOutlineProvider() {
            @Override public void getOutline(View v, Outline o) { o.setOval(0, 0, v.getWidth(), v.getHeight()); }
        };
    }

    /** Small round mic badge, drawn with Canvas (crisp at any density, nothing to decode). */
    private static class StatusBadge extends View {
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG), ink = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF r = new RectF();
        private final Path p = new Path();
        private boolean muted;
        StatusBadge(Context c) {
            super(c);
            ink.setColor(Color.WHITE);
            ink.setStyle(Paint.Style.STROKE);
            ink.setStrokeCap(Paint.Cap.ROUND);
        }
        void set(boolean m, int col) { muted = m; fill.setColor(col); invalidate(); }
        @Override protected void onDraw(Canvas c) {
            float w = getWidth(), h = getHeight(), cx = w / 2f, cy = h / 2f, u = w / 20f;
            c.drawCircle(cx, cy, w / 2f, fill);
            ink.setStyle(Paint.Style.STROKE);
            ink.setStrokeWidth(u * 1.8f);
            c.drawCircle(cx, cy, w / 2f - u * 0.9f, ink);                       // white rim
            ink.setStrokeWidth(u * 1.5f);
            r.set(cx - u * 4.2f, cy - u * 3.2f, cx + u * 4.2f, cy + u * 3.4f);  // cradle
            c.drawArc(r, 0, 180, false, ink);
            c.drawLine(cx, cy + u * 3.4f, cx, cy + u * 5.0f, ink);              // stem
            ink.setStyle(Paint.Style.FILL);
            r.set(cx - u * 2.0f, cy - u * 5.4f, cx + u * 2.0f, cy + u * 1.6f);  // capsule
            c.drawRoundRect(r, u * 2f, u * 2f, ink);
            if (muted) {                                                          // slash
                ink.setStyle(Paint.Style.STROKE);
                ink.setStrokeWidth(u * 2.6f);
                ink.setColor(fill.getColor());
                c.drawLine(cx - u * 5.2f, cy - u * 5.2f, cx + u * 5.2f, cy + u * 5.2f, ink);
                ink.setStrokeWidth(u * 1.4f);
                ink.setColor(Color.WHITE);
                c.drawLine(cx - u * 5.2f, cy - u * 5.2f, cx + u * 5.2f, cy + u * 5.2f, ink);
            }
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
            hlp = new WindowManager.LayoutParams(1, 1,
                Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE, PixelFormat.TRANSLUCENT);
            hlp.gravity = Gravity.TOP | Gravity.START;
            wm.addView(host, hlp);
            hostAttached = true;
            w.onResume();
            w.resumeTimers();
            if (!pendingWin) pageIdle(true);
            if (pendingWin) {                                    // launched from the icon: open the window right under the head
                pendingWin = false;
                h.postDelayed(() -> { if (attached && hostAttached && !winOn) expandWin(); }, 150);
            }
        } catch (Exception e) {
            try { host.removeAllViews(); } catch (Exception e2) { }   // the Activity takes the page back when it opens again
        }
    }

    private void unparkWeb() {
        if (host == null) return;
        finishJs(false, null);
        pendingWin = false;
        winOn = false;
        removeMenu();
        winDot = null;
        if (winHead != null) { try { host.removeView(winHead); } catch (Exception e) { } winHead = null; }
        host.setBackground(null);
        host.setOnTouchListener(null);
        final WebView w = MainActivity.web;
        pageIdle(false);
        unfitWeb();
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
            collapseWin(false);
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

    // ---------- Messenger-style extras ----------
    private void readState() {
        if (!attached || MainActivity.web == null) return;
        // one round trip instead of two: "state|unread"
        MainActivity.web.evaluateJavascript(JS_BOTH, v -> {
            if (v == null) return;
            String[] a = v.replace("\"", "").split("\\|");
            if (a.length > 0) paint(a[0]);
            if (a.length > 1) { try { setUnread(Integer.parseInt(a[1].trim())); } catch (Exception e) { } }
        });
        if (winOn) fwClass(true);
    }

    private void setUnread(int n) {
        if (n < 0) n = 0;
        if (n == unread) return;
        boolean more = n > unread;
        unread = n;
        unreadBadge.setText(n > 9 ? "9+" : String.valueOf(n));
        unreadBadge.setVisibility(n > 0 ? View.VISIBLE : View.GONE);
        if (more && attached) {   // little jump for a new message
            bubble.animate().cancel();
            bubble.animate().scaleX(1.18f).scaleY(1.18f).setDuration(120).withEndAction(() ->
                bubble.animate().scaleX(1f).scaleY(1f).setDuration(220).setInterpolator(new OvershootInterpolator()).start()).start();
        }
    }

    private int overlayType() {
        return Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE;
    }

    private int statusBarH() {
        int id = getResources().getIdentifier("status_bar_height", "dimen", "android");
        return id > 0 ? getResources().getDimensionPixelSize(id) : dp(24);
    }

    private TextView hbtn(String t) {
        TextView v = new TextView(this);
        v.setText(t);
        v.setTextColor(Color.WHITE);
        v.setTextSize(18);
        v.setGravity(Gravity.CENTER);
        GradientDrawable m = new GradientDrawable();
        m.setShape(GradientDrawable.OVAL);
        m.setColor(Color.WHITE);
        v.setBackground(new RippleDrawable(ColorStateList.valueOf(0x40FFFFFF), null, m));
        return v;
    }

    private void moveHead(final int tx, final int ty) {
        final int sx = lp.x, sy = lp.y;
        ValueAnimator va = ValueAnimator.ofFloat(0f, 1f);
        va.setDuration(240);
        va.setInterpolator(new OvershootInterpolator(1f));
        va.addUpdateListener(a -> {
            float f = (Float) a.getAnimatedValue();
            lp.x = (int) (sx + (tx - sx) * f);
            lp.y = (int) (sy + (ty - sy) * f);
            try { wm.updateViewLayout(bubble, lp); } catch (Exception ex) { }
        });
        va.start();
    }

    private void headToFront() {   // the page window was added after the head: re-add the head so it stays on top
        if (!attached) return;
        try { wm.removeView(bubble); wm.addView(bubble, lp); } catch (Exception e) { }
    }

    // The floating window shows the page "zoomed out": WebView lays the page out FW_SCALE times wider/taller, then the view is scaled down to fit,
    // so more fits on screen and nothing looks oversized. Touch, keyboard and the page's own layout keep working (it is a plain View transform).
    private static final float FW_SCALE = 0.85f;                         // 1.0 = old size; lower = smaller content / wider page (try 0.8 or 0.9)
    private final View.OnLayoutChangeListener fwFit = (v, l, t, r, b, ol, ot, or2, ob) -> {
        if (!winOn || ((r - l) == (or2 - ol) && (b - t) == (ob - ot))) return;
        fitWeb();
    };

    // sizes the WebView to the host window divided by FW_SCALE and shrinks it back with a View scale (also follows the keyboard resizing the window)
    private void fitWeb() {
        final WebView w = MainActivity.web;
        if (w == null || host == null || w.getParent() != host) return;
        int hw = host.getWidth(), hh = host.getHeight();
        if (hw <= 0 || hh <= 0) return;
        int ww = Math.round(hw / FW_SCALE), wh = Math.round(hh / FW_SCALE);
        ViewGroup.LayoutParams cur = w.getLayoutParams();
        if (cur == null || cur.width != ww || cur.height != wh) {
            FrameLayout.LayoutParams f = new FrameLayout.LayoutParams(ww, wh, Gravity.TOP | Gravity.START);
            w.setLayoutParams(f);
        }
        w.setPivotX(0f); w.setPivotY(0f);
        w.setScaleX(FW_SCALE); w.setScaleY(FW_SCALE);
    }

    private void unfitWeb() {
        final WebView w = MainActivity.web;
        try { if (host != null) host.removeOnLayoutChangeListener(fwFit); } catch (Exception e) { }
        if (w == null) return;
        w.setScaleX(1f); w.setScaleY(1f); w.setPivotX(w.getWidth() / 2f); w.setPivotY(w.getHeight() / 2f);
    }

    // Opens the app itself in a floating window under the head (the page lives in the background host window already).
    private boolean expandWin() {
        final WebView w = MainActivity.web;
        if (winOn || !attached || !hostAttached || hlp == null || w == null || w.getParent() != host) return false;
        DisplayMetrics dm = getResources().getDisplayMetrics();
        // Messenger style: the head stays at the top right, the window sits right under it, full width, down to the bottom.
        // (window y starts below the status bar already, so no status-bar height is added)
        final int hx = dm.widthPixels - size, hy = 0;
        int wy = dp(68);
        preX = lp.x; preY = lp.y;

        final int winW = dm.widthPixels, winH = Math.max(dp(240), dm.heightPixels - wy - dp(2));
        FrameLayout.LayoutParams wl2 = new FrameLayout.LayoutParams(Math.round(winW / FW_SCALE), Math.round(winH / FW_SCALE), Gravity.TOP | Gravity.START);
        w.setLayoutParams(wl2);
        w.setPivotX(0f); w.setPivotY(0f);
        w.setScaleX(FW_SCALE); w.setScaleY(FW_SCALE);
        host.removeOnLayoutChangeListener(fwFit);
        host.addOnLayoutChangeListener(fwFit);

        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xFF0B1233);
        bg.setCornerRadius(dp(20));                            // no title bar: rounded corners all around
        host.setBackground(bg);
        host.setClipToOutline(true);
        host.setOutlineProvider(new ViewOutlineProvider() {
            @Override public void getOutline(View v, Outline o) { o.setRoundRect(0, 0, v.getWidth(), v.getHeight(), dp(20)); }
        });
        host.setElevation(dp(12));
        host.setOnTouchListener((v, e) -> {                   // tap outside the window: fold it
            if (e.getAction() == MotionEvent.ACTION_OUTSIDE) collapseWin(true);
            return false;
        });

        hlp.x = 0;
        hlp.y = wy;
        hlp.width = dm.widthPixels;
        hlp.height = Math.max(dp(240), dm.heightPixels - wy - dp(2));
        hlp.flags = WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL | WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH;   // focusable: the keyboard works
        hlp.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE;
        try {
            wm.updateViewLayout(host, hlp);
        } catch (Exception e) { collapseWin(false); return false; }
        winOn = true;
        host.setAlpha(0f);
        host.animate().alpha(1f).setDuration(150).start();
        pageIdle(false);
        fwClass(true);                                          // the page switches to its compact floating-window layout
        h.postDelayed(() -> { if (winOn) fwClass(true); }, 450);   // once more after the WebView has resized
        h.post(() -> { headToFront(); moveHead(hx, hy); });
        return true;
    }

    private void collapseWin() { collapseWin(true); }

    private void collapseWin(boolean returnHead) {
        finishJs(false, null);
        boolean was = winOn;
        winOn = false;
        winClosedAt = SystemClock.uptimeMillis();
        final WebView w = MainActivity.web;
        removeMenu();
        winDot = null;
        if (was) fwClass(false);
        unfitWeb();
        try {
            if (winHead != null) { host.removeView(winHead); winHead = null; }
            if (w != null && w.getParent() == host) w.setLayoutParams(new FrameLayout.LayoutParams(1, 1));
            host.setOnTouchListener(null);
            if (hostAttached && hlp != null) {
                hlp.x = 0; hlp.y = 0; hlp.width = 1; hlp.height = 1;
                hlp.flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
                hlp.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_UNSPECIFIED;
                host.setBackground(null);
                host.animate().cancel();
                host.setAlpha(1f); host.setScaleX(1f); host.setScaleY(1f);
                wm.updateViewLayout(host, hlp);
            }
        } catch (Exception e) { }
        if (hostAttached) pageIdle(true);
        if (was && returnHead && attached) moveHead(preX, preY);
    }

    // While the page is only parked (1x1, folded) nobody sees it: pause its CSS animations (page class v15hid) so it stops burning CPU/battery.
    // The web page already uses this class for hidden tabs; sound, mic, timers and GPS are not affected.
    private void pageIdle(boolean idle) {
        final WebView w = MainActivity.web;
        if (w == null) return;
        try { w.evaluateJavascript("document.documentElement.classList.toggle('v15hid'," + idle + ")", null); } catch (Exception e) { }
    }

    // tells the page it lives in the small floating window (compact fluid layout, no blur / looping decorations)
    private void fwClass(boolean on) {
        final WebView w = MainActivity.web;
        if (w == null) return;
        try { w.evaluateJavascript("document.documentElement.classList.toggle('fw'," + on + ")", null); } catch (Exception e) { }
    }

    // ---------- dropdown menu of the floating window ----------
    private FrameLayout jsView;          // in-window dialog for alert / confirm / prompt
    private JsResult jsRes;

    private void finishJs(boolean ok, String text) {
        final FrameLayout v = jsView;
        final JsResult r = jsRes;
        jsView = null;
        jsRes = null;
        if (v != null) { try { host.removeView(v); } catch (Exception e) { } }
        if (r == null) return;
        try {
            if (r instanceof JsPromptResult) { if (ok) ((JsPromptResult) r).confirm(text == null ? "" : text); else r.cancel(); }
            else if (ok) r.confirm(); else r.cancel();
        } catch (Exception e) { }
    }

    private TextView jsButton(String label, boolean primary, View.OnClickListener l) {
        TextView t = new TextView(this);
        t.setText(label);
        t.setTextSize(15);
        t.setTypeface(null, Typeface.BOLD);
        t.setGravity(Gravity.CENTER);
        t.setTextColor(Color.WHITE);
        t.setPadding(dp(18), 0, dp(18), 0);
        GradientDrawable g = new GradientDrawable();
        g.setCornerRadius(dp(12));
        g.setColor(primary ? 0xFF2557FF : 0x33FFFFFF);
        t.setBackground(g);
        t.setOnClickListener(l);
        return t;
    }

    private void showJs(String msg, String def, boolean confirm, boolean prompt, JsResult r) {
        if (host == null || !winOn) { try { r.cancel(); } catch (Exception e) { } return; }
        finishJs(false, null);                                    // a dialog is already open: cancel it
        jsRes = r;
        final FrameLayout scrim = new FrameLayout(this);
        scrim.setBackgroundColor(0x99000000);
        scrim.setClickable(true);                                 // swallow taps behind the dialog
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(20), dp(18), dp(20), dp(16));
        GradientDrawable cb = new GradientDrawable();
        cb.setColor(0xFF0F1A4A);
        cb.setCornerRadius(dp(18));
        cb.setStroke(dp(1), 0x33FFFFFF);
        card.setBackground(cb);
        card.setElevation(dp(10));
        TextView tv = new TextView(this);
        tv.setText(msg == null ? "" : msg);
        tv.setTextSize(15);
        tv.setTextColor(Color.WHITE);
        card.addView(tv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        final EditText et;
        if (prompt) {
            et = new EditText(this);
            et.setText(def == null ? "" : def);
            et.setSingleLine(true);
            et.setTextColor(Color.WHITE);
            et.setTextSize(15);
            LinearLayout.LayoutParams ep = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            ep.topMargin = dp(12);
            card.addView(et, ep);
            et.requestFocus();
        } else et = null;
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.END);
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44));
        bp.leftMargin = dp(8);
        if (confirm || prompt) row.addView(jsButton("Cancel", false, v -> finishJs(false, null)), bp);
        row.addView(jsButton("OK", true, v -> finishJs(true, et != null ? et.getText().toString() : null)), bp);
        LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rp.topMargin = dp(16);
        card.addView(row, rp);
        FrameLayout.LayoutParams cp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
        cp.leftMargin = dp(20);
        cp.rightMargin = dp(20);
        scrim.addView(card, cp);
        host.addView(scrim, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        jsView = scrim;
    }

    private void toggleMenu() { if (menuView != null) closeMenu(); else openMenu(); }

    private LinearLayout menuItem(String icon, String label, int color, View.OnClickListener l) {
        LinearLayout r = new LinearLayout(this);
        r.setOrientation(LinearLayout.HORIZONTAL);
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setPadding(dp(14), 0, dp(16), 0);
        TextView ic = new TextView(this);
        ic.setText(icon);
        ic.setTextSize(16);
        ic.setTextColor(color);
        ic.setGravity(Gravity.CENTER);
        r.addView(ic, new LinearLayout.LayoutParams(dp(26), ViewGroup.LayoutParams.WRAP_CONTENT));
        TextView tv = new TextView(this);
        tv.setText(label);
        tv.setTextSize(14);
        tv.setTextColor(color);
        tv.setTypeface(null, Typeface.BOLD);
        tv.setSingleLine(true);
        tv.setPadding(dp(8), 0, 0, 0);
        r.addView(tv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        r.setBackground(new RippleDrawable(ColorStateList.valueOf(0x33FFFFFF), null, new ColorDrawable(Color.WHITE)));
        r.setOnClickListener(l);
        r.setTag(tv);
        return r;
    }

    private void openMenu() {
        if (!winOn || host == null || menuView != null) return;
        confirmExit = false;
        FrameLayout scrim = new FrameLayout(this);               // transparent: a tap anywhere outside the card closes the menu
        scrim.setOnClickListener(v -> closeMenu());
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable cb = new GradientDrawable();
        cb.setColor(0xFF0F1A4A);
        cb.setCornerRadius(dp(16));
        cb.setStroke(dp(1), 0x33FFFFFF);
        card.setBackground(cb);
        card.setClipToOutline(true);
        card.setOutlineProvider(new ViewOutlineProvider() {
            @Override public void getOutline(View v, Outline o) { o.setRoundRect(0, 0, v.getWidth(), v.getHeight(), dp(16)); }
        });
        card.setElevation(dp(10));
        card.setPadding(0, dp(4), 0, dp(4));
        final int rowH = dp(46);
        card.addView(menuItem("\u2922", "Open full screen", Color.WHITE, v -> { closeMenu(); collapseWin(true); openApp(); }),
            new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, rowH));
        if (state.equals("live") || state.equals("muted")) {
            final boolean muted = state.equals("muted");
            card.addView(menuItem("\u25CF", muted ? "Unmute mic" : "Mute mic", muted ? 0xFF4ADE80 : 0xFFFFB4BE, v -> { closeMenu(); toggleMic(); }),
                new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, rowH));
        }
        card.addView(menuItem("\u2014", "Fold to head", Color.WHITE, v -> { closeMenu(); collapseWin(true); }),
            new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, rowH));
        card.addView(menuItem("\u25CC", "Hide head", Color.WHITE, v -> { closeMenu(); collapseWin(false); setShown(false); }),
            new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, rowH));
        View div = new View(this);
        div.setBackgroundColor(0x22FFFFFF);
        LinearLayout.LayoutParams dv = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1));
        dv.setMargins(dp(12), dp(4), dp(12), dp(4));
        card.addView(div, dv);
        final LinearLayout closeRow = menuItem("\u2715", "Close app", 0xFFFF6B7D, null);
        closeRow.setOnClickListener(v -> {
            if (!confirmExit) {                                   // first tap asks, second tap closes
                confirmExit = true;
                ((TextView) closeRow.getTag()).setText("Tap again to close");
                h.postDelayed(() -> { if (confirmExit && menuView != null) { confirmExit = false; ((TextView) closeRow.getTag()).setText("Close app"); } }, 3000);
                return;
            }
            closeMenu();
            collapseWin(false);
            MainActivity.exitApp();                               // sends "leave", closes the page + task
            stopSelf();
        });
        card.addView(closeRow, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, rowH));
        FrameLayout.LayoutParams cp = new FrameLayout.LayoutParams(dp(208), ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP | Gravity.END);
        cp.topMargin = dp(10);
        cp.rightMargin = dp(8);
        scrim.addView(card, cp);
        FrameLayout.LayoutParams sp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
        host.addView(scrim, sp);
        menuView = scrim;
        card.setAlpha(0f);
        card.setTranslationY(-dp(8));
        card.animate().alpha(1f).translationY(0f).setDuration(140).setInterpolator(new DecelerateInterpolator()).start();
    }

    private void closeMenu() {
        final View m = menuView;
        if (m == null) return;
        menuView = null;
        confirmExit = false;
        m.animate().alpha(0f).setDuration(110).withEndAction(() -> { try { host.removeView(m); } catch (Exception e) { } }).start();
    }

    private void removeMenu() {           // no animation: the window is going away
        if (menuView == null) return;
        try { host.removeView(menuView); } catch (Exception e) { }
        menuView = null;
        confirmExit = false;
    }

    // round X at the bottom centre: drop the head on it to hide it
    private void showTarget() {
        if (targetOn) return;
        DisplayMetrics dm = getResources().getDisplayMetrics();
        int ts = dp(64);
        target = new FrameLayout(this);
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.OVAL);
        g.setColor(0xCC1B1F2B);
        g.setStroke(dp(2), 0x88FFFFFF);
        target.setBackground(g);
        TextView x = new TextView(this);
        x.setText("\u2715");
        x.setTextColor(Color.WHITE);
        x.setTextSize(24);
        x.setGravity(Gravity.CENTER);
        target.addView(x, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        tlp = new WindowManager.LayoutParams(ts, ts, overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE, PixelFormat.TRANSLUCENT);
        tlp.gravity = Gravity.TOP | Gravity.START;
        tlp.x = (dm.widthPixels - ts) / 2;
        tlp.y = dm.heightPixels - ts - dp(96);
        try {
            wm.addView(target, tlp);
            targetOn = true;
            target.setAlpha(0f);
            target.setScaleX(0.6f);
            target.setScaleY(0.6f);
            target.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(160).start();
        } catch (Exception e) { target = null; }
    }

    private void hideTarget() {
        if (!targetOn) return;
        targetOn = false;
        final FrameLayout t = target;
        target = null;
        t.animate().alpha(0f).scaleX(0.6f).scaleY(0.6f).setDuration(140).withEndAction(() -> {
            try { wm.removeView(t); } catch (Exception e) { }
        }).start();
    }

    private int dp(int v) { return (int) (v * getResources().getDisplayMetrics().density + 0.5f); }

    private final View.OnTouchListener touch = new View.OnTouchListener() {
        float downX, downY;
        int startX, startY;
        boolean moved, longDone, overT;
        final Runnable longPress = () -> {
            longDone = true;
            bubble.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
            if (winOn) toggleMenu(); else toggleMic();   // window open: long-press the head = dropdown menu
        };

        @Override public boolean onTouch(View v, MotionEvent e) {
            DisplayMetrics dm = getResources().getDisplayMetrics();
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    startX = lp.x; startY = lp.y;
                    downX = e.getRawX(); downY = e.getRawY();
                    moved = false; longDone = false; overT = false;
                    h.postDelayed(longPress, 600);
                    return true;
                case MotionEvent.ACTION_MOVE: {
                    float mx = e.getRawX() - downX, my = e.getRawY() - downY;
                    if (!moved && Math.hypot(mx, my) > dp(8)) {
                        moved = true;
                        h.removeCallbacks(longPress);
                        collapseWin(false);
                        showTarget();
                        bubble.animate().cancel();
                        bubble.animate().scaleX(1.1f).scaleY(1.1f).setDuration(120).start();   // lifted
                    }
                    if (moved) {
                        int tcx = dm.widthPixels / 2, tcy = dm.heightPixels - dp(96) - dp(32);
                        int nx = (int) (startX + mx), ny = (int) (startY + my);
                        boolean now = Math.hypot(nx + size / 2 - tcx, ny + size / 2 - tcy) < dp(90);
                        if (now && !overT) {
                            bubble.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                            if (target != null) target.animate().scaleX(1.25f).scaleY(1.25f).setDuration(120).start();
                        } else if (!now && overT && target != null) {
                            target.animate().scaleX(1f).scaleY(1f).setDuration(120).start();
                        }
                        overT = now;
                        lp.x = now ? tcx - size / 2 : nx;      // the X pulls the head in
                        lp.y = now ? tcy - size / 2 : ny;
                        try { wm.updateViewLayout(bubble, lp); } catch (Exception ex) { }
                    }
                    return true;
                }
                case MotionEvent.ACTION_UP: {
                    h.removeCallbacks(longPress);
                    if (moved) {
                        hideTarget();
                        if (overT) {   // dropped on the X: end the call and close the whole app
                            bubble.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
                            bubble.animate().scaleX(0f).scaleY(0f).alpha(0f).setDuration(160).withEndAction(() -> {
                                collapseWin(false);
                                MainActivity.exitApp();   // sends "leave" (call ends), closes the page + task
                                stopSelf();
                            }).start();
                            return true;
                        }
                        bubble.animate().scaleX(1f).scaleY(1f).setDuration(150).start();
                        final int tx = (lp.x + size / 2 < dm.widthPixels / 2) ? 0 : dm.widthPixels - size;
                        lp.y = Math.max(0, Math.min(lp.y, dm.heightPixels - size));
                        ValueAnimator va = ValueAnimator.ofInt(lp.x, tx);   // springs to the nearest edge
                        va.setDuration(320);
                        va.setInterpolator(new OvershootInterpolator(1.2f));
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
                    } else if (!longDone) {   // tap: open the app in the floating window / fold it back
                        if (winOn) collapseWin(true);
                        else if (SystemClock.uptimeMillis() - winClosedAt > 400) openApp();   // floating window removed: the head always opens the normal full screen
                    }
                    return true;
                }
                case MotionEvent.ACTION_CANCEL:
                    h.removeCallbacks(longPress);
                    if (moved) {
                        hideTarget();
                        bubble.animate().scaleX(1f).scaleY(1f).setDuration(150).start();
                    }
                    return true;
            }
            return false;
        }
    };
}
