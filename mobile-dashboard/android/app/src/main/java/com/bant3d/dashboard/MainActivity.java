package com.bant3d.dashboard;

import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.text.InputType;
import android.util.TypedValue;
import android.view.ViewGroup;
import android.webkit.HttpAuthHandler;
import android.webkit.WebView;
import android.widget.EditText;
import android.widget.LinearLayout;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {
    private static final String PREFS = "bant3d_auth";
    private static final String KEY_USER = "user";
    private static final String KEY_PASS = "pass";

    private boolean autoAuthTried = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        installAuthClient();
    }

    @Override
    public void onStart() {
        super.onStart();
        installAuthClient();
    }

    private void installAuthClient() {
        if (this.bridge == null) {
            return;
        }

        this.bridge.setWebViewClient(
            new BridgeWebViewClient(this.bridge) {
                @Override
                public void onReceivedHttpAuthRequest(
                    WebView view,
                    HttpAuthHandler handler,
                    String host,
                    String realm
                ) {
                    SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
                    String savedUser = prefs.getString(KEY_USER, "");
                    String savedPass = prefs.getString(KEY_PASS, "");

                    if (!autoAuthTried && !savedUser.isEmpty() && !savedPass.isEmpty()) {
                        autoAuthTried = true;
                        view.setHttpAuthUsernamePassword(host, realm, savedUser, savedPass);
                        handler.proceed(savedUser, savedPass);
                        return;
                    }

                    runOnUiThread(() -> showLoginDialog(handler, prefs, savedUser, savedPass, host, realm, view));
                }
            }
        );
    }

    private void showLoginDialog(
        HttpAuthHandler handler,
        SharedPreferences prefs,
        String savedUser,
        String savedPass,
        String host,
        String realm,
        WebView view
    ) {
        int pad = (int) TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            16,
            getResources().getDisplayMetrics()
        );

        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(pad, pad, pad, 0);
        layout.setLayoutParams(
            new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        );

        EditText userInput = new EditText(this);
        userInput.setHint("Usuario");
        userInput.setInputType(InputType.TYPE_CLASS_TEXT);
        userInput.setText(savedUser);
        layout.addView(userInput);

        EditText passInput = new EditText(this);
        passInput.setHint("Contraseña");
        passInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        passInput.setText(savedPass);
        layout.addView(passInput);

        new AlertDialog.Builder(this)
            .setTitle("Acceso Bant3D Dashboard")
            .setMessage("Introduce las mismas credenciales que en la web.")
            .setView(layout)
            .setCancelable(false)
            .setPositiveButton("Entrar", (dialog, which) -> {
                String user = userInput.getText().toString().trim();
                String pass = passInput.getText().toString();
                prefs.edit().putString(KEY_USER, user).putString(KEY_PASS, pass).apply();
                autoAuthTried = true;
                view.setHttpAuthUsernamePassword(host, realm, user, pass);
                handler.proceed(user, pass);
            })
            .setNegativeButton("Cancelar", (dialog, which) -> handler.cancel())
            .show();
    }
}
