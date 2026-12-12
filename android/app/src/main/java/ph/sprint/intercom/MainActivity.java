package ph.sprint.intercom;

import android.Manifest;
import android.animation.ObjectAnimator;
import android.animation.PropertyValuesHolder;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.Dialog;
import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.content.MutableContextWrapper;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import java.util.ArrayList;

public class MainActivity extends Activity {
    static final String URL = "https://y-sprintcom.onrender.com/";
    static final String HOST = Uri.parse(URL).getHost();
    static final int BRAND = 0xFF041A6E;
    static final int LIGHT = 0xFFF4F6FC;   // same light tone as the page's own splash: no blue flash while it loads
    static WebView web;                // the bubble talks to the page through this
    static MainActivity inst;
    static volatile boolean inRoomNow;              // updated by the polls: is the rider inside a room with the mic available?
    static final String ACT_SETTINGS = "ph.sprint.intercom.SETTINGS";
    private static long lastToggle;
    static volatile boolean exiting;     // true only when the rider taps "Exit" in the notification
    // Offline Mode (v1.6): after the rider passes the OfflineGate the page is loaded from the LAN / hotspot server instead of the online site
    static volatile boolean offlineMode;
    static volatile String lanHost, lanUrlCur;

    // our own site: the online host, or (only in Offline Mode) the LAN server the rider logged in to
    static boolean isOwn(String host) {
        return host != null && (host.equals(HOST) || (offlineMode && host.equals(lanHost)));
    }

    // "Back to Online": restart the app's page and Activity so the online website loads again
    static void restartOnline() {
        OfflineGate.dismiss();
        if (web != null && offlineMode) { try { web.evaluateJavascript("try{sendLeave()}catch(e){}", null); } catch (Exception e) { } }
        offlineMode = false; lanHost = null; lanUrlCur = null;
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            killWeb();
            BubbleService.hostWeb(false);
            MainActivity m = inst;
            if (m != null && !m.isFinishing() && !m.isDestroyed()) m.recreate();   // fresh page -> loads the online URL
        }, 500);
    }

    // The page (WebView) is kept alive in a static field so it survives this Activity: minimised, swiped from Recents, or recreated.
    static void detachWeb() {
        if (web != null && web.getParent() instanceof ViewGroup) ((ViewGroup) web.getParent()).removeView(web);
    }

    static void killWeb() {
        if (web == null) return;
        detachWeb();
        try { web.destroy(); } catch (Exception e) { }
        web = null;
    }

    // "Exit" button: tell the server we left (frees the slot at once), then really close the page, the task and the service
    static void exitApp() {
        exiting = true;
        if (web != null) { try { web.evaluateJavascript("try{sendLeave()}catch(e){}", null); } catch (Exception e) { } }
        final MainActivity m = inst;
        if (m != null) m.finishAndRemoveTask();
        new Handler(Looper.getMainLooper()).postDelayed(MainActivity::killWeb, 700);
    }

    // put the page back inside this Activity (it may be parked in the background overlay)
    private void attachWeb() {
        if (web == null || root == null || web.getParent() == root) return;
        detachWeb();
        if (web.getContext() instanceof MutableContextWrapper) ((MutableContextWrapper) web.getContext()).setBaseContext(this);
        web.setScaleX(1f); web.setScaleY(1f);          // the floating window shows the page zoomed out; the full app is always 100%
        root.addView(web, 0, new FrameLayout.LayoutParams(-1, -1));
    }

    // mic on/off from the bubble, headset button, volume button
    static void toggleMic() {
        long now = System.currentTimeMillis();
        if (now - lastToggle < 400 || web == null) return;   // ignore double events
        lastToggle = now;
        web.evaluateJavascript("(function(){var r=document.getElementById('room'),t=document.getElementById('talk');if(r&&t&&r.classList.contains('on'))t.click()})()", null);
    }

    private static final int REQ_PERMS = 1, REQ_WEB_PERMS = 2, REQ_FILE = 3;

    private final Handler h = new Handler(Looper.getMainLooper());
    private FrameLayout root;
    private View customView;                              // HTML5 fullscreen (video / YouTube)
    private WebChromeClient.CustomViewCallback customCb;
    private boolean askedPerms, askedOverlay;

    // loading / error screen
    private LinearLayout splash;
    private ImageView splashLogo;
    private ProgressBar bar;
    private TextView status;
    private Button retryBtn;
    private ObjectAnimator splashPulse;
    private boolean failed;
    private boolean autoFloat, pageUp;
    private int floatTries;   // opened from the launcher: go straight to the chat-head floating window
    private long bornAt;

    // file picker (chat photos / files) and camera/mic requests coming from the page (QR scan etc.)
    private ValueCallback<Uri[]> fileCb;
    private PermissionRequest pendingReq;
    private int verCode;
    private Dialog envDialog;

    // navigator.share() does not exist in WebView: this hands the "Invite" share to Android's share sheet
    private static final String SHARE_JS = "(function(){if(navigator.share||!window.SprintApp)return;"
        + "navigator.share=function(d){try{SprintApp.share((d&&d.title)||'',(d&&d.text)||'',(d&&d.url)||'')}catch(e){}return Promise.resolve()};"
        + "navigator.canShare=function(d){return !(d&&d.files&&d.files.length)}})()";

    private static class Bridge {
        @JavascriptInterface public boolean isOffline() { return offlineMode; }
        @JavascriptInterface public void restartOnline() {
            if (!offlineMode) return;
            new Handler(Looper.getMainLooper()).post(MainActivity::restartOnline);
        }
        @JavascriptInterface public void share(final String title, final String text, final String url) {
            new Handler(Looper.getMainLooper()).post(() -> {
                Context c = inst != null ? inst : BubbleService.inst;
                if (c == null) return;
                String cur = web != null ? web.getUrl() : null;
                if (cur == null || !isOwn(Uri.parse(cur).getHost())) return;   // only our own site
                StringBuilder t = new StringBuilder();
                if (text != null && !text.isEmpty()) t.append(text);
                if (url != null && !url.isEmpty()) { if (t.length() > 0) t.append("\n"); t.append(url); }
                if (t.length() == 0) return;
                Intent i = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, t.toString());
                if (title != null && !title.isEmpty()) i.putExtra(Intent.EXTRA_SUBJECT, title);
                try { c.startActivity(Intent.createChooser(i, "I-share").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Exception e) { }
            });
        }
    }

    private final Runnable retryRun = () -> retryNow();
    private final Runnable slowRun = () -> {
        if (!failed && splash.getVisibility() == View.VISIBLE)
            status.setText("Gumigising pa ang server, sandali lang…");
    };
    // keeps the screen on while the rider is inside a room
    private final Runnable awakePoll = new Runnable() {
        @Override public void run() {
            if (web != null) {
                web.evaluateJavascript(BubbleService.JS, v -> {
                    boolean inRoom = v != null && (v.contains("live") || v.contains("muted"));
                    inRoomNow = inRoom;
                    boolean keepOn = getSharedPreferences("sprint", MODE_PRIVATE).getBoolean("keepOn", true);
                    if (inRoom && keepOn) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                });
            }
            h.postDelayed(this, 3000);
        }
    };

    @SuppressWarnings("deprecation")
    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        inst = this;
        exiting = false;
        bornAt = System.currentTimeMillis();
        // Opened from the launcher icon: no full screen at all. This (transparent) Activity only starts the page and hands it to the
        // chat head + floating window, then goes to the back. Needs overlay permission and the bubble service (mic or GPS permission).
        autoFloat = canAutoFloat(b == null && getIntent() != null && Intent.ACTION_MAIN.equals(getIntent().getAction()));
        // fresh == false: the page is still running from an earlier screen (kept alive in the background) -> reuse it, do NOT reload
        final boolean fresh = web == null;
        if (fresh) {
            // wrapped context: the page must outlive this Activity (swiped from Recents, recreated...) without leaking it
            web = new WebView(new MutableContextWrapper(getApplicationContext()));
            web.setBackgroundColor(LIGHT);
        }
        // NOTE: no LAYER_TYPE_HARDWARE here. The window is already hardware accelerated (manifest);
        // forcing a hardware layer on a WebView can freeze / flicker CSS animations on some phones.
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.TRANSPARENT);   // stays see-through while we float straight away
        if (!autoFloat) fullMode();
        buildSplash();
        setContentView(root);
        try { verCode = getPackageManager().getPackageInfo(getPackageName(), 0).versionCode; } catch (Exception e) { }
        if (fresh) setupWeb();

        // these callbacks point at THIS Activity, so they are set again on every new Activity
        web.setDownloadListener((url, ua, cd, mime, len) -> download(url, ua, cd, mime));

        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                if (!r.isForMainFrame()) return false;
                Uri u = r.getUrl();
                if (isOwn(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception e) { }
                return true;
            }
            @Override public void onPageStarted(WebView v, String url, Bitmap icon) {
                failed = false;
                v.evaluateJavascript(SHARE_JS, null);
            }
            @Override public void onPageFinished(WebView v, String url) {
                v.evaluateJavascript(SHARE_JS, null);
                if (!failed) { hideSplash(); pageUp = true; }
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (!r.isForMainFrame()) return;
                if (offlineMode) {
                    showError("Hindi maabot ang offline server (" + lanHost + ").\nSiguraduhing nakabukas ang server at nasa iisang hotspot / Wi-Fi ka.\nAuto-retry sa loob ng 5 segundo…");
                    return;
                }
                showError("Walang koneksyon sa internet o hindi maabot ang server.\nAuto-retry sa loob ng 5 segundo…");
                OfflineGate.checkOffline(MainActivity.this, off -> { if (off) enterOfflineGate(); });
            }
            // the LAN server uses a self-signed certificate (so the mic works): accept it ONLY for the host the rider logged in to
            @Override public void onReceivedSslError(WebView v, SslErrorHandler hd, SslError e) {
                String host = null;
                try { host = Uri.parse(e.getUrl()).getHost(); } catch (Exception x) { }
                if (offlineMode && host != null && host.equals(lanHost)) hd.proceed(); else hd.cancel();
            }
            @Override public void onReceivedHttpError(WebView v, WebResourceRequest r, WebResourceResponse res) {
                if (r.isForMainFrame() && res.getStatusCode() >= 500 && !offlineMode)
                    showError("Gumigising pa ang server (libre kasi sa Render, pwedeng abutin ng 30-60 segundo).\nAuto-retry sa loob ng 5 segundo…");
            }
            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
                // the WebView crashed / was killed for memory: rebuild it instead of crashing the whole app
                killWeb();
                BubbleService.hostWeb(false);          // drop the empty background host, if the page was parked there
                if (inst == MainActivity.this && !isFinishing() && !isDestroyed()) recreate();
                return true;
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onProgressChanged(WebView v, int p) {
                bar.setProgress(p);
                if (!failed) status.setText("Nagloload… " + p + "%");
            }
            // alert / confirm / prompt: while the page is in the floating window (chat head) they are shown inside that window
            @Override public boolean onJsAlert(WebView v, String url, String msg, JsResult r) {
                return BubbleService.jsDialog(msg, null, false, false, r);
            }
            @Override public boolean onJsConfirm(WebView v, String url, String msg, JsResult r) {
                return BubbleService.jsDialog(msg, null, true, false, r);
            }
            @Override public boolean onJsPrompt(WebView v, String url, String msg, String def, JsPromptResult r) {
                return BubbleService.jsDialog(msg, def, true, true, r);
            }
            @Override public void onPermissionRequest(final PermissionRequest r) {
                runOnUiThread(() -> {
                    if (!isOwn(r.getOrigin().getHost())) { r.deny(); return; }
                    ArrayList<String> need = new ArrayList<>();
                    for (String res : r.getResources()) {
                        if (res.equals(PermissionRequest.RESOURCE_AUDIO_CAPTURE) && !has(Manifest.permission.RECORD_AUDIO)) need.add(Manifest.permission.RECORD_AUDIO);
                        if (res.equals(PermissionRequest.RESOURCE_VIDEO_CAPTURE) && !has(Manifest.permission.CAMERA)) need.add(Manifest.permission.CAMERA);   // QR scanner
                    }
                    if (need.isEmpty()) { r.grant(r.getResources()); return; }
                    if (pendingReq != null) pendingReq.deny();
                    pendingReq = r;
                    requestPermissions(need.toArray(new String[0]), REQ_WEB_PERMS);
                });
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest r) {
                if (pendingReq == r) pendingReq = null;
            }
            @Override public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback cb) {
                cb.invoke(origin, isOwn(Uri.parse(origin).getHost()), false);
            }
            // "Pick image" / chat photos and files
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (fileCb != null) fileCb.onReceiveValue(null);
                fileCb = cb;
                try {
                    startActivityForResult(p.createIntent(), REQ_FILE);
                } catch (Exception e) {
                    fileCb = null;
                    Toast.makeText(MainActivity.this, "Hindi mabuksan ang file picker.", Toast.LENGTH_SHORT).show();
                    return false;
                }
                return true;
            }
            @Override public void onShowCustomView(View v, CustomViewCallback cb) {
                if (customView != null) { cb.onCustomViewHidden(); return; }
                customView = v; customCb = cb;
                v.setBackgroundColor(Color.BLACK);
                root.addView(v, new FrameLayout.LayoutParams(-1, -1));
                web.setVisibility(View.GONE);
                getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
            }
            @Override public void onHideCustomView() { hideCustom(); }
        });

        applyOrientation();
        if (fresh || (getIntent() != null && getIntent().getData() != null)) web.loadUrl(startUrl(getIntent()));
        if (fresh) h.postDelayed(slowRun, 8000);
        // no internet at start (the service worker may still show the old page, so no load error comes): ask for Offline Mode
        if (fresh) h.postDelayed(() -> OfflineGate.checkOffline(MainActivity.this, off -> { if (off && !offlineMode) enterOfflineGate(); }), 1500);
        if (ACT_SETTINGS.equals(getIntent().getAction())) h.postDelayed(() -> showSettings(), 700);
        checkEnvironment();
    }

    private boolean canAutoFloat(boolean launcherStart) {
        return false && launcherStart && Settings.canDrawOverlays(this)   // chat-head floating window removed: always normal full screen
            && (has(Manifest.permission.RECORD_AUDIO) || has(Manifest.permission.ACCESS_FINE_LOCATION));
    }

    // normal full-screen mode: opaque brand window with the page inside
    private void fullMode() {
        getWindow().setStatusBarColor(LIGHT);
        getWindow().setNavigationBarColor(LIGHT);
        int ui = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= 26) ui |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        getWindow().getDecorView().setSystemUiVisibility(ui);
        root.setBackgroundColor(LIGHT);
        attachWeb();
    }

    // something went wrong while we were floating (no internet, offline gate...): come to the front so the rider can see it
    private void surface() {
        if (isFinishing() || exiting) return;
        if (autoFloat) { autoFloat = false; fullMode(); }
        if (!hasWindowFocus() && System.currentTimeMillis() - bornAt < 30000)
            try { startActivity(new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP)); } catch (Exception e) { }
    }

    // one-time WebView configuration (the page itself is created once and then lives on)
    @SuppressWarnings("deprecation")
    private void setupWeb() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setGeolocationEnabled(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setTextZoom(100);                       // phone font size must not break the page layout
        s.setAllowFileAccess(false);
        s.setUserAgentString(s.getUserAgentString() + " SprintApp/1.2 SprintVer/" + verCode);   // the page shows "Update App · NEW" when the admin sets a higher versionCode

        // a new app version always starts with a fresh copy of the website (no stale cached page)
        SharedPreferences sp = getSharedPreferences("sprint", MODE_PRIVATE);
        try {
            PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            verCode = pi.versionCode;
            if (sp.getInt("ver", 0) != pi.versionCode) {
                web.clearCache(true);
                sp.edit().putInt("ver", pi.versionCode).apply();
            }
        } catch (Exception e) { }

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);

        web.addJavascriptInterface(new Bridge(), "SprintApp");
    }

    // invite link tapped outside the app -> open that exact room link here
    private String startUrl(Intent i) {
        if (offlineMode && lanUrlCur != null) return lanUrlCur;
        Uri d = i != null ? i.getData() : null;
        if (d != null && "https".equals(d.getScheme()) && HOST.equals(d.getHost())) return d.toString();
        return URL;
    }

    @Override protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        setIntent(i);
        if (ACT_SETTINGS.equals(i.getAction())) { showSettings(); return; }
        if (Intent.ACTION_MAIN.equals(i.getAction()) && canAutoFloat(true)) { autoFloat = true; floatTries = 0; h.postDelayed(this::floatIfWanted, 100); }
        if (i.getData() != null && web != null) { failed = false; web.loadUrl(startUrl(i)); }
    }

    private void applyOrientation() {
        boolean portrait = getSharedPreferences("sprint", MODE_PRIVATE).getBoolean("portrait", false);
        if (Build.VERSION.SDK_INT == Build.VERSION_CODES.O) return;   // translucent window: Android 8.0 refuses a fixed orientation
        setRequestedOrientation(portrait ? ActivityInfo.SCREEN_ORIENTATION_PORTRAIT : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
    }

    // opened from the notification "Settings" button or by long-pressing the app icon
    private void showSettings() {
        final SharedPreferences sp = getSharedPreferences("sprint", MODE_PRIVATE);
        final String[] items = {
            "Volume button = mic on/off (habang nasa room; hindi magbabago ang volume)",
            "I-lock sa portrait (hindi iikot ang screen)",
            "Panatilihing bukas ang screen habang nasa room",
            "Ipakita ulit ang mga paalala"};
        final boolean[] on = {sp.getBoolean("volPtt", false), sp.getBoolean("portrait", false), sp.getBoolean("keepOn", true), false};
        AlertDialog.Builder dlg = new AlertDialog.Builder(this).setTitle("Mga Setting")
            .setMultiChoiceItems(items, on, (d, i, c) -> on[i] = c)
            .setPositiveButton("I-save", (d, w) -> {
                SharedPreferences.Editor e = sp.edit().putBoolean("volPtt", on[0]).putBoolean("portrait", on[1]).putBoolean("keepOn", on[2]);
                if (on[3]) e.putBoolean("hideWarn", false).putBoolean("battAsked", false);
                e.apply();
                applyOrientation();
                BubbleService.refresh();
            })
            .setNegativeButton("Kanselahin", null);
        if (offlineMode) dlg.setNeutralButton("Back to Online", (d, w) -> restartOnline());
        dlg.show();
    }

    @Override public boolean dispatchKeyEvent(KeyEvent e) {
        int k = e.getKeyCode();
        if ((k == KeyEvent.KEYCODE_VOLUME_DOWN || k == KeyEvent.KEYCODE_VOLUME_UP) && inRoomNow
            && getSharedPreferences("sprint", MODE_PRIVATE).getBoolean("volPtt", false)) {
            if (e.getAction() == KeyEvent.ACTION_DOWN && e.getRepeatCount() == 0) toggleMic();
            return true;
        }
        return super.dispatchKeyEvent(e);
    }

    // Many phones (Xiaomi, Oppo, Vivo, Samsung...) kill background apps: ask once to be exempted so the intercom does not cut out
    private void askBattery() {
        final SharedPreferences sp = getSharedPreferences("sprint", MODE_PRIVATE);
        if (sp.getBoolean("battAsked", false)) return;
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        if (pm == null || pm.isIgnoringBatteryOptimizations(getPackageName())) { sp.edit().putBoolean("battAsked", true).apply(); return; }
        if (envDialog != null && envDialog.isShowing()) return;   // try again next time
        sp.edit().putBoolean("battAsked", true).apply();
        String brand = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.toLowerCase();
        String extra = (brand.contains("xiaomi") || brand.contains("redmi") || brand.contains("poco") || brand.contains("oppo")
            || brand.contains("realme") || brand.contains("vivo") || brand.contains("oneplus") || brand.contains("huawei") || brand.contains("honor"))
            ? "\n\nSa phone mo, i-ON din ang 'Autostart' / 'Background activity' para sa Y-SprintCom sa App settings." : "";
        new AlertDialog.Builder(this).setTitle("Para hindi maputol ang intercom")
            .setMessage("Payagan ang app na tumakbo sa background (i-exempt sa battery optimization) para tuloy-tuloy ang boses kahit naka-lock ang screen." + extra)
            .setPositiveButton("Sige", (d, w) -> {
                try { startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))); }
                catch (Exception e) { }
            })
            .setNegativeButton("Hindi muna", null).show();
    }

    // ---------- loading / error screen ----------

    private void buildSplash() {
        splash = new LinearLayout(this);
        splash.setOrientation(LinearLayout.VERTICAL);
        splash.setGravity(Gravity.CENTER);
        splash.setBackgroundColor(BRAND);
        splash.setClickable(true);            // swallow touches while loading
        splash.setPadding(dp(32), dp(32), dp(32), dp(32));

        splashLogo = new ImageView(this);
        splashLogo.setImageResource(R.drawable.bubble_logo);
        splashLogo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        splash.addView(splashLogo, new LinearLayout.LayoutParams(dp(96), dp(96)));

        TextView title = new TextView(this);
        title.setText("Y-SprintCom");
        title.setTextColor(Color.WHITE);
        title.setTextSize(20);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setLetterSpacing(0.12f);
        LinearLayout.LayoutParams tl = new LinearLayout.LayoutParams(-2, -2);
        tl.topMargin = dp(16);
        splash.addView(title, tl);

        bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        bar.setProgressTintList(ColorStateList.valueOf(0xFFFFC72C));
        bar.setProgressBackgroundTintList(ColorStateList.valueOf(0x33FFFFFF));
        LinearLayout.LayoutParams bl = new LinearLayout.LayoutParams(dp(220), dp(6));
        bl.topMargin = dp(24);
        splash.addView(bar, bl);

        status = new TextView(this);
        status.setText("Nagloload…");
        status.setTextColor(0xCCFFFFFF);
        status.setTextSize(14);
        status.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams sl = new LinearLayout.LayoutParams(-2, -2);
        sl.topMargin = dp(16);
        splash.addView(status, sl);

        retryBtn = new Button(this);
        retryBtn.setText("Subukan ulit");
        retryBtn.setVisibility(View.GONE);
        retryBtn.setOnClickListener(v -> retryNow());
        LinearLayout.LayoutParams rl = new LinearLayout.LayoutParams(-2, -2);
        rl.topMargin = dp(16);
        splash.addView(retryBtn, rl);

        root.addView(splash, new FrameLayout.LayoutParams(-1, -1));
        // no loading splash: this overlay now only appears when there is a connection error
        splash.setVisibility(View.GONE);
    }

    private void startSplashPulse() {
        if (splashPulse == null) {
            splashPulse = ObjectAnimator.ofPropertyValuesHolder(splashLogo,
                PropertyValuesHolder.ofFloat(View.SCALE_X, 1f, 1.12f),
                PropertyValuesHolder.ofFloat(View.SCALE_Y, 1f, 1.12f));
            splashPulse.setDuration(800);
            splashPulse.setRepeatCount(ObjectAnimator.INFINITE);
            splashPulse.setRepeatMode(ObjectAnimator.REVERSE);
        }
        if (!splashPulse.isStarted()) splashPulse.start();
    }

    private void hideSplash() {
        h.removeCallbacks(slowRun);
        h.removeCallbacks(retryRun);
        if (splash.getVisibility() != View.VISIBLE) return;
        splash.animate().alpha(0f).setDuration(300).withEndAction(() -> {
            splash.setVisibility(View.GONE);
            splash.setAlpha(1f);
            if (splashPulse != null) splashPulse.cancel();
        }).start();
    }

    private void showError(String msg) {
        failed = true;
        surface();
        h.removeCallbacks(slowRun);
        splash.animate().cancel();
        splash.setAlpha(1f);
        splash.setVisibility(View.VISIBLE);
        if (splashPulse != null) splashPulse.cancel();
        bar.setVisibility(View.INVISIBLE);
        status.setText(msg);
        retryBtn.setVisibility(View.VISIBLE);
        h.removeCallbacks(retryRun);
        h.postDelayed(retryRun, 5000);
    }

    private void retryNow() {
        h.removeCallbacks(retryRun);
        failed = false;
        retryBtn.setVisibility(View.GONE);
        bar.setProgress(0);
        bar.setVisibility(View.VISIBLE);
        status.setText("Sinusubukan ulit…");
        startSplashPulse();
        if (web != null) web.loadUrl(offlineMode && lanUrlCur != null ? lanUrlCur : URL);
    }

    // ---------- Offline Mode ----------

    private void enterOfflineGate() {
        if (offlineMode || isFinishing() || isDestroyed() || OfflineGate.showing()) return;
        h.removeCallbacks(retryRun);
        h.removeCallbacks(slowRun);
        if (web != null) web.stopLoading();
        failed = true;                                  // the back button must not walk the page history while the window is open
        surface();
        OfflineGate.show(this, this::startOffline, MainActivity::restartOnline);
    }

    private void startOffline(String url) {
        offlineMode = true;
        lanUrlCur = url;
        lanHost = Uri.parse(url).getHost();
        failed = false;
        retryBtn.setVisibility(View.GONE);
        Toast.makeText(this, "Offline Mode: kumokonekta sa " + lanHost, Toast.LENGTH_LONG).show();
        if (web != null) web.loadUrl(url);
    }

    // ---------- helpers ----------

    private boolean has(String p) { return checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED; }

    private int dp(int v) { return (int) (v * getResources().getDisplayMetrics().density + 0.5f); }

    private void download(String url, String ua, String cd, String mime) {
        if (!url.startsWith("http")) {
            Toast.makeText(this, "Hindi ma-download ang file na ito sa app.", Toast.LENGTH_SHORT).show();
            return;
        }
        String name = URLUtil.guessFileName(url, cd, mime);
        DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
        String cookie = CookieManager.getInstance().getCookie(url);
        for (int attempt = 0; attempt < 2; attempt++) {
            try {
                DownloadManager.Request q = new DownloadManager.Request(Uri.parse(url));
                if (mime != null) q.setMimeType(mime);
                if (cookie != null) q.addRequestHeader("Cookie", cookie);
                if (ua != null) q.addRequestHeader("User-Agent", ua);
                q.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                if (attempt == 0) q.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
                else q.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, name);   // old Android without storage permission
                dm.enqueue(q);
                Toast.makeText(this, "Dinadownload: " + name, Toast.LENGTH_SHORT).show();
                return;
            } catch (Exception e) { }
        }
        try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception e) { }
    }

    private void hideCustom() {
        if (customView == null) return;
        root.removeView(customView);
        customView = null;
        web.setVisibility(View.VISIBLE);
        getWindow().getDecorView().setSystemUiVisibility(0);
        if (customCb != null) { customCb.onCustomViewHidden(); customCb = null; }
    }

    // Tells the rider WHY animations may be missing (the page hides many of them when the phone says "no animations")
    private void checkEnvironment() {
        final SharedPreferences sp = getSharedPreferences("sprint", MODE_PRIVATE);
        if (sp.getBoolean("hideWarn", false)) return;
        StringBuilder m = new StringBuilder();
        try {
            float scale = Settings.Global.getFloat(getContentResolver(), Settings.Global.ANIMATOR_DURATION_SCALE, 1f);
            if (scale == 0f) m.append("Naka-OFF ang animation ng phone mo (Settings > Developer options > Animator duration scale, o 'Remove animations' sa Accessibility). Kaya hindi lalabas ang maraming animation ng app. I-ON ito at buksan ulit ang app.\n\n");
        } catch (Exception e) { }
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null && pm.isPowerSaveMode()) m.append("Naka-ON ang Battery Saver. Pinapabagal nito ang animation at ang intercom sa background. I-OFF ito habang nagra-ride.\n\n");
        } catch (Exception e) { }
        if (Build.VERSION.SDK_INT >= 26) {
            try {
                PackageInfo p = WebView.getCurrentWebViewPackage();
                int major = Integer.parseInt(p.versionName.split("\\.")[0]);
                if (major < 100) m.append("Luma ang Android System WebView (v" + major + "). I-update ito sa Play Store para gumana ang mga bagong animation at effects.");
            } catch (Exception e) { }
        }
        if (m.length() == 0) return;
        envDialog = new AlertDialog.Builder(this).setTitle("Paalala").setMessage(m.toString().trim())
            .setPositiveButton("OK", null)
            .setNegativeButton("Buksan ang Settings", (d, w) -> {
                try { startActivity(new Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS)); }
                catch (Exception e) { try { startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)); } catch (Exception e2) { } }
            })
            .setNeutralButton("Huwag nang ipakita", (d, w) -> sp.edit().putBoolean("hideWarn", true).apply())
            .show();
    }

    // ---------- lifecycle ----------

    @Override protected void onResume() {
        super.onResume();
        setupPermissions();
        h.postDelayed(this::floatIfWanted, 100);   // head + floating window right away
        h.removeCallbacks(awakePoll);
        h.post(awakePoll);
        UpdateChecker.check(this, verCode);
    }

    @Override protected void onPause() {
        h.removeCallbacks(awakePoll);
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        super.onPause();
    }

    // Opened from the launcher icon: no full screen. As soon as the bubble service is up, the page goes to the background host,
    // the chat head + floating window open right away (the page keeps loading there, its own splash shows inside the window)
    // and this transparent Activity steps back. If that is not possible, the app simply stays full screen.
    private void floatIfWanted() {
        if (!autoFloat || failed || exiting || isFinishing() || isDestroyed()) return;
        if (!Settings.canDrawOverlays(this)) { autoFloat = false; fullMode(); return; }
        if (BubbleService.inst == null) {   // the service is still starting
            if (floatTries++ < 40) h.postDelayed(this::floatIfWanted, 150);
            else { autoFloat = false; fullMode(); }
            return;
        }
        autoFloat = false;
        floatTries = 0;
        BubbleService.openWindowOnPark();
        BubbleService.show(true);
        BubbleService.hostWeb(true);
        moveTaskToBack(true);
    }

    @Override protected void onStart() {
        super.onStart();
        if (autoFloat) return;             // launching straight into the floating window: the page stays out of this Activity
        fullMode();                        // bring the page back from the background host
        BubbleService.show(false);
        BubbleService.hostWeb(false);
    }

    @Override protected void onStop() {
        super.onStop();
        if (exiting) return;
        // minimised or swiped away: show the bubble and park the page in a 1x1 overlay so it keeps running as a "visible" page
        BubbleService.show(true);
        BubbleService.hostWeb(true);
    }

    @Override public void onBackPressed() {
        if (customView != null) { hideCustom(); return; }
        if (web != null && web.canGoBack() && !failed) web.goBack(); else moveTaskToBack(true);   // keep the intercom running
    }

    @Override protected void onDestroy() {
        h.removeCallbacksAndMessages(null);
        OfflineGate.dismiss();
        if (exiting) {
            stopService(new Intent(this, BubbleService.class));   // the page itself is closed by exitApp() after the "leave" went out
        } else if (web != null) {
            // keep the page alive (static): just stop it from holding on to this Activity
            if (web.getParent() == root) root.removeView(web);
            if (web.getContext() instanceof MutableContextWrapper) ((MutableContextWrapper) web.getContext()).setBaseContext(getApplicationContext());
        }
        if (inst == this) inst = null;
        super.onDestroy();
    }

    @Override protected void onActivityResult(int code, int res, Intent data) {
        if (code == REQ_FILE) {
            if (fileCb != null) {
                fileCb.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res, data));
                fileCb = null;
            }
            return;
        }
        super.onActivityResult(code, res, data);
    }

    private void setupPermissions() {
        ArrayList<String> need = new ArrayList<>();
        ArrayList<String> want = new ArrayList<>();
        want.add(Manifest.permission.RECORD_AUDIO);
        want.add(Manifest.permission.ACCESS_FINE_LOCATION);
        if (Build.VERSION.SDK_INT >= 33) want.add(Manifest.permission.POST_NOTIFICATIONS);
        if (Build.VERSION.SDK_INT >= 31) want.add(Manifest.permission.BLUETOOTH_CONNECT);   // Bluetooth helmet headset mic/speaker
        for (String p : want) if (!has(p)) need.add(p);
        if (!need.isEmpty() && !askedPerms) {
            askedPerms = true;
            requestPermissions(need.toArray(new String[0]), REQ_PERMS);
            return;
        }
        BubbleService.start(this);
        if (!Settings.canDrawOverlays(this) && !askedOverlay) {   // "Display over other apps" (one time)
            askedOverlay = true;
            startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
            return;
        }
        askBattery();
    }

    @Override public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        if (code == REQ_WEB_PERMS) {
            PermissionRequest r = pendingReq;
            pendingReq = null;
            if (r == null) return;
            ArrayList<String> ok = new ArrayList<>();
            for (String x : r.getResources()) {
                if (x.equals(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) { if (has(Manifest.permission.RECORD_AUDIO)) ok.add(x); }
                else if (x.equals(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) { if (has(Manifest.permission.CAMERA)) ok.add(x); }
                else ok.add(x);
            }
            if (ok.isEmpty()) r.deny(); else r.grant(ok.toArray(new String[0]));
            return;
        }
        setupPermissions();
    }
}
