package ph.sprint.intercom;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import org.json.JSONObject;

/** Once per app start: reads <site>/app-version.json and offers a new APK if its versionCode is higher. Fails silently. */
class UpdateChecker {
    private static boolean done;

    static void check(final Activity a, final int current) {
        if (done) return;
        done = true;
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(MainActivity.URL + "app-version.json").openConnection();
                c.setConnectTimeout(8000);
                c.setReadTimeout(8000);
                String type = c.getContentType();
                if (c.getResponseCode() != 200 || type == null || !type.contains("json")) return;
                StringBuilder sb = new StringBuilder();
                try (BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream()))) {
                    String line;
                    while ((line = r.readLine()) != null && sb.length() < 4096) sb.append(line);
                }
                JSONObject j = new JSONObject(sb.toString());
                final String url = j.optString("url", "");
                final String name = j.optString("versionName", "");
                final String notes = j.optString("notes", "");
                if (j.optInt("versionCode", 0) <= current || !url.startsWith("https://")) return;
                a.runOnUiThread(() -> {
                    if (a.isFinishing() || a.isDestroyed()) return;
                    new AlertDialog.Builder(a)
                        .setTitle("May bagong update" + (name.isEmpty() ? "" : " (v" + name + ")"))
                        .setMessage(notes.isEmpty() ? "May bagong bersyon ng Y-SprintCom." : notes)
                        .setPositiveButton("I-download", (d, w) -> {
                            try { a.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception e) { }
                        })
                        .setNegativeButton("Mamaya", null)
                        .show();
                });
            } catch (Exception e) { }
        }).start();
    }
}
