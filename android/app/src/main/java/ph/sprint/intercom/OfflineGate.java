package ph.sprint.intercom;

import android.app.Activity;
import android.app.Dialog;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.net.ConnectivityManager;
import android.net.DhcpInfo;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.text.InputType;
import android.util.Base64;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HashSet;
import java.util.Set;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;

/**
 * Offline Mode gate (v1.6).
 * When the phone has no internet the app shows this floating window ("you are entering Offline Mode"),
 * asks for the offline password and, after Login, opens the LAN / hotspot server (the same website, run with LAN_MODE=1).
 *
 *   Login            -> checks the password, then opens the LAN server
 *   Add              -> adds a new offline password (and, optionally, the host's address)
 *   Back to Online   -> restarts the app (reloads the online website)
 *   Save password    -> remembers the password (encrypted with the Android Keystore) and fills it in next time
 *   Contact Developer-> opens the developer's contact link
 *
 * There is deliberately NO show/hide-password button.
 */
final class OfflineGate {
    // ---- change these two lines if the developer's contact changes ----
    static final String DEV_NAME = "Renz Zy Braza";
    static final String DEV_CONTACT_URL = "https://m.me/manongpanget";
    // ---- default offline password (always accepted; extra passwords can still be added with "Add") ----
    static final String DEFAULT_PW = "manongpanget";

    private static final String P = "sprint_offline";
    private static final String KEY_ALIAS = "sprint_offline_key";
    private static final int ITER = 6000;
    private static final int GOLD = 0xFFFFC72C, NAVY = 0xFF0A1E7A, INK = 0xFFFFFFFF, RED = 0xFFE8112D, FIELD = 0x26FFFFFF;

    private static Dialog dlg;
    private static int fails;
    private static long lockUntil;

    interface OnEnter { void enter(String url); }
    interface OnBool { void done(boolean v); }

    static boolean showing() { return dlg != null && dlg.isShowing(); }

    static void dismiss() {
        try { if (dlg != null) dlg.dismiss(); } catch (Exception e) { }
        dlg = null;
    }

    // ---------------------------------------------------------------- connectivity

    /** true = the phone has no working internet (checked twice: network state, then a real DNS lookup of the site). */
    static void checkOffline(final Context c, final OnBool cb) {
        final Handler main = new Handler(Looper.getMainLooper());
        new Thread(() -> {
            boolean off;
            if (validated(c)) off = false;
            else {
                try { InetAddress.getByName(MainActivity.HOST); off = false; }   // resolves -> internet works (just not "validated")
                catch (Exception e) { off = true; }
            }
            final boolean r = off;
            main.post(() -> cb.done(r));
        }).start();
    }

    private static boolean validated(Context c) {
        try {
            ConnectivityManager cm = (ConnectivityManager) c.getSystemService(Context.CONNECTIVITY_SERVICE);
            Network n = cm.getActiveNetwork();
            if (n == null) return false;
            NetworkCapabilities nc = cm.getNetworkCapabilities(n);
            return nc != null && nc.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                && nc.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
        } catch (Exception e) { return true; }   // cannot tell -> do not block the rider
    }

    // ---------------------------------------------------------------- LAN server address

    /** Works out where the LAN server is: the address the rider added, this phone itself (Termux), or the hotspot owner (gateway). */
    private static void resolveServer(final Context c, final OnEnter cb) {
        final Handler main = new Handler(Looper.getMainLooper());
        new Thread(() -> {
            final String url = lanUrl(c);
            main.post(() -> cb.enter(url));
        }).start();
    }

    private static String lanUrl(Context c) {
        String a = prefs(c).getString("addr", "");
        if (a != null && !a.isEmpty()) return urlFor(a);
        if (portOpen("127.0.0.1", 3000)) return "http://127.0.0.1:3000/";      // this phone runs the server (Termux)
        String gw = gateway(c);
        return "https://" + (gw != null ? gw : "192.168.43.1") + ":3443/";     // 192.168.43.1 = usual Android hotspot address
    }

    private static String urlFor(String a) {
        String host = a, port = "";
        int i = a.lastIndexOf(':');
        if (i > 0) { host = a.substring(0, i); port = a.substring(i + 1); }
        boolean https = port.isEmpty() || port.equals("3443") || port.equals("443");
        if (port.isEmpty()) port = "3443";
        return (https ? "https" : "http") + "://" + host + ":" + port + "/";
    }

    private static boolean portOpen(String host, int port) {
        try (Socket s = new Socket()) { s.connect(new InetSocketAddress(host, port), 350); return true; }
        catch (Exception e) { return false; }
    }

    @SuppressWarnings("deprecation")
    private static String gateway(Context c) {
        try {
            WifiManager wm = (WifiManager) c.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            DhcpInfo d = wm.getDhcpInfo();
            if (d == null || d.gateway == 0) return null;
            int g = d.gateway;
            return (g & 0xff) + "." + ((g >> 8) & 0xff) + "." + ((g >> 16) & 0xff) + "." + ((g >> 24) & 0xff);
        } catch (Exception e) { return null; }
    }

    // ---------------------------------------------------------------- password storage

    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences(P, Context.MODE_PRIVATE); }

    private static String b64(byte[] b) { return Base64.encodeToString(b, Base64.NO_WRAP); }
    private static byte[] unb64(String s) { return Base64.decode(s, Base64.NO_WRAP); }

    private static byte[] pbkdf(String pw, byte[] salt) throws Exception {
        return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA1").generateSecret(new PBEKeySpec(pw.toCharArray(), salt, ITER, 256)).getEncoded();
    }

    /** Makes sure the default password is stored (so Login, Add and hasAny() all see it). */
    private static void ensureDefault(Context c) {
        if (!prefs(c).getBoolean("defPwSeeded", false) || !verifyStored(c, DEFAULT_PW)) {
            if (verifyStored(c, DEFAULT_PW) || addPassword(c, DEFAULT_PW))
                prefs(c).edit().putBoolean("defPwSeeded", true).apply();
        }
    }

    private static boolean hasAny(Context c) { ensureDefault(c); return !prefs(c).getStringSet("pws", new HashSet<>()).isEmpty(); }

    private static boolean verify(Context c, String pw) {
        if (DEFAULT_PW.equals(pw)) return true;
        return verifyStored(c, pw);
    }

    private static boolean verifyStored(Context c, String pw) {
        try {
            for (String e : prefs(c).getStringSet("pws", new HashSet<>())) {
                String[] p = e.split(":");
                if (p.length == 2 && MessageDigest.isEqual(pbkdf(pw, unb64(p[0])), unb64(p[1]))) return true;
            }
        } catch (Exception e) { }
        return false;
    }

    private static boolean addPassword(Context c, String pw) {
        try {
            byte[] salt = new byte[16];
            new SecureRandom().nextBytes(salt);
            Set<String> s = new HashSet<>(prefs(c).getStringSet("pws", new HashSet<>()));
            s.add(b64(salt) + ":" + b64(pbkdf(pw, salt)));
            return prefs(c).edit().putStringSet("pws", s).commit();
        } catch (Exception e) { return false; }
    }

    // "Save password": AES-GCM with a key that never leaves the Android Keystore
    private static SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) return (SecretKey) ks.getKey(KEY_ALIAS, null);
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        g.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build());
        return g.generateKey();
    }

    private static String seal(String s) {
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, key());
            return b64(c.getIV()) + ":" + b64(c.doFinal(s.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception e) { return null; }
    }

    private static String unseal(String s) {
        try {
            String[] p = s.split(":");
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, unb64(p[0])));
            return new String(c.doFinal(unb64(p[1])), StandardCharsets.UTF_8);
        } catch (Exception e) { return null; }
    }

    // ---------------------------------------------------------------- UI helpers

    private static int dp(Context c, int v) { return (int) (v * c.getResources().getDisplayMetrics().density + 0.5f); }

    private static GradientDrawable box(int color, int radiusDp, Context c) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(dp(c, radiusDp));
        return g;
    }

    private static TextView label(Context c, String t, int sp, int color, boolean bold) {
        TextView v = new TextView(c);
        v.setText(t);
        v.setTextSize(sp);
        v.setTextColor(color);
        if (bold) v.setTypeface(Typeface.DEFAULT_BOLD);
        return v;
    }

    private static Button button(Context c, String t, int bg, int fg) {
        Button b = new Button(c);
        b.setText(t);
        b.setAllCaps(false);
        b.setTextColor(fg);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setBackground(box(bg, 12, c));
        b.setStateListAnimator(null);
        return b;
    }

    private static EditText field(Context c, String hint, boolean secret) {
        EditText e = new EditText(c);
        e.setHint(hint);
        e.setHintTextColor(0x88FFFFFF);
        e.setTextColor(INK);
        e.setSingleLine(true);
        e.setInputType(secret ? InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD
                              : InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        e.setBackground(box(FIELD, 12, c));
        e.setPadding(dp(c, 14), dp(c, 12), dp(c, 14), dp(c, 12));
        return e;
    }

    private static LinearLayout.LayoutParams lp(Context c, int w, int topDp) {
        LinearLayout.LayoutParams l = new LinearLayout.LayoutParams(w, -2);
        l.topMargin = dp(c, topDp);
        return l;
    }

    /** A floating, rounded window over the app. Back key sends the app to the background instead of closing it. */
    private static Dialog floating(final Activity a, View content) {
        final Dialog d = new Dialog(a);
        d.requestWindowFeature(Window.FEATURE_NO_TITLE);
        ScrollView sv = new ScrollView(a);
        sv.addView(content);
        d.setContentView(sv);
        d.setCancelable(false);
        d.setCanceledOnTouchOutside(false);
        Window w = d.getWindow();
        if (w != null) {
            w.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            w.setLayout(Math.min(a.getResources().getDisplayMetrics().widthPixels - dp(a, 28), dp(a, 400)), WindowManager.LayoutParams.WRAP_CONTENT);
            w.setGravity(Gravity.CENTER);
            w.setDimAmount(0.65f);
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
        return d;
    }

    private static LinearLayout card(Context c) {
        LinearLayout l = new LinearLayout(c);
        l.setOrientation(LinearLayout.VERTICAL);
        l.setBackground(box(NAVY, 22, c));
        l.setPadding(dp(c, 20), dp(c, 20), dp(c, 20), dp(c, 18));
        return l;
    }

    // ---------------------------------------------------------------- the floating window

    static void show(final Activity a, final OnEnter onEnter, final Runnable onBackOnline) {
        if (showing()) return;
        final SharedPreferences sp = prefs(a);

        LinearLayout c = card(a);
        c.addView(label(a, "📡  OFFLINE MODE", 20, GOLD, true));
        c.addView(label(a, "Walang internet. Papasok ka sa Offline Mode (LAN / hotspot). "
            + "Ilagay ang password para makapasok. Dapat nasa iisang hotspot o Wi-Fi ng host ang lahat ng rider.", 14, INK, false), lp(a, -2, 8));

        final TextView msg = label(a, "", 13, 0xFFFFB4BD, true);
        msg.setVisibility(View.GONE);
        c.addView(msg, lp(a, -2, 10));

        final EditText pw = field(a, "Password", true);
        pw.setImeOptions(EditorInfo.IME_ACTION_DONE);
        c.addView(pw, lp(a, -1, 12));

        final CheckBox save = new CheckBox(a);
        save.setText("I-save ang password");
        save.setTextColor(INK);
        save.setButtonTintList(ColorStateList.valueOf(GOLD));
        c.addView(save, lp(a, -2, 6));

        if (sp.getBoolean("saveOn", false)) {
            String s = sp.getString("saved", null);
            String plain = s == null ? null : unseal(s);
            if (plain != null) { pw.setText(plain); save.setChecked(true); }
        }

        LinearLayout row = new LinearLayout(a);
        row.setOrientation(LinearLayout.HORIZONTAL);
        final Button login = button(a, "Login", GOLD, 0xFF1A1A1A);
        final Button add = button(a, "Add", 0x33FFFFFF, INK);
        LinearLayout.LayoutParams l1 = new LinearLayout.LayoutParams(0, dp(a, 48), 1f);
        LinearLayout.LayoutParams l2 = new LinearLayout.LayoutParams(0, dp(a, 48), 1f);
        l2.leftMargin = dp(a, 10);
        row.addView(login, l1);
        row.addView(add, l2);
        c.addView(row, lp(a, -1, 10));

        Button back = button(a, "↩  Back to Online (restart app)", RED, INK);
        LinearLayout.LayoutParams bl = new LinearLayout.LayoutParams(-1, dp(a, 48));
        bl.topMargin = dp(a, 10);
        c.addView(back, bl);

        TextView dev = label(a, "Contact Developer · " + DEV_NAME, 13, GOLD, true);
        dev.setGravity(Gravity.CENTER);
        dev.setPaintFlags(dev.getPaintFlags() | android.graphics.Paint.UNDERLINE_TEXT_FLAG);
        dev.setPadding(0, dp(a, 10), 0, dp(a, 4));
        c.addView(dev, lp(a, -1, 8));

        final Dialog d = floating(a, c);
        dlg = d;

        d.setOnKeyListener((di, code, ev) -> {
            if (code == KeyEvent.KEYCODE_BACK && ev.getAction() == KeyEvent.ACTION_UP) { a.moveTaskToBack(true); return true; }
            return code == KeyEvent.KEYCODE_BACK;
        });

        if (!hasAny(a)) {
            msg.setTextColor(GOLD);
            msg.setText("Wala pang password sa phone na ito. Pindutin ang Add para gumawa.");
            msg.setVisibility(View.VISIBLE);
        }

        final Runnable doLogin = () -> {
            long now = SystemClock.elapsedRealtime();
            if (now < lockUntil) {
                msg.setTextColor(0xFFFFB4BD);
                msg.setText("Sobrang daming mali. Subukan ulit sa " + ((lockUntil - now) / 1000 + 1) + " segundo.");
                msg.setVisibility(View.VISIBLE);
                return;
            }
            String p = pw.getText().toString();
            if (!hasAny(a)) { msg.setTextColor(GOLD); msg.setText("Wala pang password. Pindutin ang Add para gumawa."); msg.setVisibility(View.VISIBLE); return; }
            if (p.isEmpty()) { msg.setTextColor(0xFFFFB4BD); msg.setText("Ilagay ang password."); msg.setVisibility(View.VISIBLE); return; }
            login.setEnabled(false);
            new Thread(() -> {
                final boolean ok = verify(a, p);
                a.runOnUiThread(() -> {
                    login.setEnabled(true);
                    if (!ok) {
                        if (++fails >= 5) { fails = 0; lockUntil = SystemClock.elapsedRealtime() + 30000; }
                        msg.setTextColor(0xFFFFB4BD);
                        msg.setText("Maling password.");
                        msg.setVisibility(View.VISIBLE);
                        return;
                    }
                    fails = 0;
                    SharedPreferences.Editor e = sp.edit();
                    String sealed = save.isChecked() ? seal(p) : null;
                    if (sealed != null) e.putString("saved", sealed).putBoolean("saveOn", true);
                    else e.remove("saved").putBoolean("saveOn", false);
                    e.apply();
                    msg.setTextColor(GOLD);
                    msg.setText("Kumokonekta sa offline server…");
                    msg.setVisibility(View.VISIBLE);
                    login.setEnabled(false);
                    resolveServer(a, url -> { dismiss(); onEnter.enter(url); });
                });
            }).start();
        };
        login.setOnClickListener(v -> doLogin.run());
        pw.setOnEditorActionListener((v, id, ev) -> { if (id == EditorInfo.IME_ACTION_DONE) { doLogin.run(); return true; } return false; });

        add.setOnClickListener(v -> showAdd(a, pw, msg));
        back.setOnClickListener(v -> { dismiss(); onBackOnline.run(); });
        dev.setOnClickListener(v -> {
            try { a.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(DEV_CONTACT_URL)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
            catch (Exception e) { Toast.makeText(a, "Developer: " + DEV_NAME + " — " + DEV_CONTACT_URL, Toast.LENGTH_LONG).show(); }
        });

        d.show();
    }

    /** "Add": add an offline password (needs a current one if some already exist) and, optionally, the host's address. */
    private static void showAdd(final Activity a, final EditText mainPw, final TextView mainMsg) {
        final boolean first = !hasAny(a);
        LinearLayout c = card(a);
        c.addView(label(a, "➕  Magdagdag ng password", 18, GOLD, true));
        c.addView(label(a, first ? "Gumawa ng password para sa Offline Mode (kahit 4 na character)."
                                 : "Ilagay muna ang kasalukuyang password bago magdagdag.", 13, INK, false), lp(a, -2, 6));

        final TextView err = label(a, "", 13, 0xFFFFB4BD, true);
        err.setVisibility(View.GONE);
        c.addView(err, lp(a, -2, 8));

        final EditText cur = field(a, "Kasalukuyang password", true);
        if (!first) c.addView(cur, lp(a, -1, 10));
        final EditText p1 = field(a, "Bagong password", true);
        final EditText p2 = field(a, "Ulitin ang bagong password", true);
        final EditText addr = field(a, "Address ng host (optional) hal. 192.168.43.1", false);
        String old = prefs(a).getString("addr", "");
        if (old != null && !old.isEmpty()) addr.setText(old);
        c.addView(p1, lp(a, -1, 10));
        c.addView(p2, lp(a, -1, 10));
        c.addView(addr, lp(a, -1, 10));

        LinearLayout row = new LinearLayout(a);
        Button ok = button(a, "I-save", GOLD, 0xFF1A1A1A);
        Button no = button(a, "Kanselahin", 0x33FFFFFF, INK);
        LinearLayout.LayoutParams l1 = new LinearLayout.LayoutParams(0, dp(a, 48), 1f);
        LinearLayout.LayoutParams l2 = new LinearLayout.LayoutParams(0, dp(a, 48), 1f);
        l2.leftMargin = dp(a, 10);
        row.addView(ok, l1);
        row.addView(no, l2);
        c.addView(row, lp(a, -1, 14));

        final Dialog d = floating(a, c);
        d.setCancelable(true);
        d.setOnKeyListener(null);
        no.setOnClickListener(v -> d.dismiss());
        ok.setOnClickListener(v -> {
            String n1 = p1.getText().toString(), n2 = p2.getText().toString(), ad = addr.getText().toString().trim();
            String e = null;
            if (!first && !verify(a, cur.getText().toString())) e = "Mali ang kasalukuyang password.";
            else if (n1.length() < 4) e = "Kahit 4 na character ang password.";
            else if (!n1.equals(n2)) e = "Hindi magkapareho ang dalawang password.";
            else if (!ad.isEmpty() && !ad.matches("^[A-Za-z0-9.\\-]+(:[0-9]{2,5})?$")) e = "Mali ang address. Hal: 192.168.43.1 o 192.168.43.1:3443";
            if (e != null) { err.setText(e); err.setVisibility(View.VISIBLE); return; }
            if (!addPassword(a, n1)) { err.setText("Hindi na-save. Subukan ulit."); err.setVisibility(View.VISIBLE); return; }
            prefs(a).edit().putString("addr", ad).apply();
            mainPw.setText(n1);
            mainMsg.setTextColor(GOLD);
            mainMsg.setText("Naidagdag na ang password. Pindutin ang Login.");
            mainMsg.setVisibility(View.VISIBLE);
            d.dismiss();
        });
        d.show();
    }
}
