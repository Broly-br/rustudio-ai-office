package org.brolybr.rustudioaioffice;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Environment;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebChromeClient;
import android.webkit.DownloadListener;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.ValueCallback;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

public final class MainActivity extends Activity {
    private static final int STORAGE_PERMISSION_REQUEST = 41;
    private static final int FILE_CHOOSER_REQUEST = 42;
    private static final String PREFERENCES = "office";
    private static final String SERVER_URL = "server_url";
    private static final int BACKGROUND = Color.rgb(12, 17, 29);
    private static final int PANEL = Color.rgb(21, 29, 43);
    private static final int TEXT = Color.rgb(243, 246, 251);
    private static final int MUTED = Color.rgb(154, 168, 187);
    private static final int MINT = Color.rgb(115, 229, 188);

    private SharedPreferences preferences;
    private WebView webView;
    private TextView serverNotice;
    private ValueCallback<Uri[]> filePathCallback;
    private String serverOrigin;
    private DownloadManager.Request pendingDownload;
    private String pendingDownloadName;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(BACKGROUND);
        getWindow().setNavigationBarColor(BACKGROUND);
        preferences = getSharedPreferences(PREFERENCES, MODE_PRIVATE);
        String saved = preferences.getString(SERVER_URL, "");
        if (saved.trim().isEmpty()) {
            showConnectionForm("");
        } else {
            openOffice(saved);
        }
    }

    private void showConnectionForm(String message) {
        if (webView != null) {
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(null);
                filePathCallback = null;
            }
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_VERTICAL);
        root.setPadding(dp(24), dp(28), dp(24), dp(28));
        root.setBackgroundColor(BACKGROUND);

        TextView mark = new TextView(this);
        mark.setText("R");
        mark.setTextColor(BACKGROUND);
        mark.setTextSize(24);
        mark.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        mark.setGravity(Gravity.CENTER);
        mark.setBackgroundColor(MINT);
        LinearLayout.LayoutParams markParams = new LinearLayout.LayoutParams(dp(54), dp(54));
        markParams.bottomMargin = dp(24);
        root.addView(mark, markParams);

        TextView title = new TextView(this);
        title.setText("Seu escritório de desenvolvimento");
        title.setTextColor(TEXT);
        title.setTextSize(25);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        root.addView(title);

        TextView description = new TextView(this);
        description.setText("Informe o endereço HTTPS do servidor coordenador do AI Office (por exemplo, https://office.seudominio.com). Não cole aqui o URL MCP do RusStudio; esse URL é informado depois, dentro do painel.");
        description.setTextColor(MUTED);
        description.setTextSize(14);
        description.setPadding(0, dp(12), 0, dp(24));
        root.addView(description);

        EditText urlInput = new EditText(this);
        urlInput.setSingleLine(true);
        urlInput.setTextColor(TEXT);
        urlInput.setHintTextColor(MUTED);
        urlInput.setHint("https://seu-servidor.example");
        urlInput.setText(preferences.getString(SERVER_URL, ""));
        urlInput.setInputType(17);
        urlInput.setPadding(dp(14), dp(12), dp(14), dp(12));
        urlInput.setBackgroundColor(PANEL);
        root.addView(urlInput, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(52)));

        TextView error = new TextView(this);
        error.setTextColor(Color.rgb(255, 160, 165));
        error.setTextSize(12);
        error.setText(message);
        error.setPadding(0, dp(8), 0, dp(8));
        root.addView(error);

        Button connect = new Button(this);
        connect.setText("Conectar ao escritório");
        connect.setTextColor(BACKGROUND);
        connect.setAllCaps(false);
        connect.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        connect.setBackgroundTintList(android.content.res.ColorStateList.valueOf(MINT));
        LinearLayout.LayoutParams buttonParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(52));
        buttonParams.topMargin = dp(8);
        root.addView(connect, buttonParams);
        connect.setOnClickListener(view -> {
            String value = urlInput.getText().toString().trim();
            Uri uri = Uri.parse(value);
            if ("web.rustudio.org".equalsIgnoreCase(uri.getHost())) {
                error.setText("Esse é o endereço do MCP do RusStudio, não do AI Office. Primeiro hospede o coordenador e informe aqui a URL raiz dele; depois conecte o MCP dentro do painel.");
                return;
            }
            if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null
                    || uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null
                    || (uri.getPath() != null && !uri.getPath().isEmpty() && !"/".equals(uri.getPath()))) {
                error.setText("Use a URL HTTPS raiz do servidor AI Office, sem caminho, usuário, senha ou parâmetros.");
                return;
            }
            String normalized = value.replaceAll("/+$", "");
            preferences.edit().putString(SERVER_URL, normalized).apply();
            openOffice(normalized);
        });

        setContentView(root);
        fitSystemBars(root);
    }

    private void openOffice(String baseUrl) {
        Uri base = Uri.parse(baseUrl);
        if (!"https".equalsIgnoreCase(base.getScheme()) || base.getHost() == null) {
            preferences.edit().remove(SERVER_URL).apply();
            showConnectionForm("O endereço salvo não é um endereço HTTPS válido.");
            return;
        }
        serverOrigin = base.getScheme() + "://" + base.getAuthority();

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(BACKGROUND);

        Button changeServer = new Button(this);
        changeServer.setText("‹  Endereço do servidor");
        changeServer.setTextColor(TEXT);
        changeServer.setAllCaps(false);
        changeServer.setBackgroundColor(BACKGROUND);
        root.addView(changeServer, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(44)));
        changeServer.setOnClickListener(view -> showConnectionForm(""));

        serverNotice = new TextView(this);
        serverNotice.setTextColor(Color.rgb(255, 210, 150));
        serverNotice.setTextSize(13);
        serverNotice.setPadding(dp(16), dp(10), dp(16), dp(10));
        serverNotice.setBackgroundColor(PANEL);
        serverNotice.setVisibility(View.GONE);
        serverNotice.setOnClickListener(view -> webView.reload());
        root.addView(serverNotice, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(false);
        settings.setSafeBrowsingEnabled(true);
        webView.setBackgroundColor(BACKGROUND);
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = callback;
                try {
                    startActivityForResult(params.createIntent(), FILE_CHOOSER_REQUEST);
                    return true;
                } catch (ActivityNotFoundException error) {
                    filePathCallback = null;
                    callback.onReceiveValue(null);
                    showServerNotice("Não foi possível abrir o seletor de arquivos neste dispositivo.");
                    return false;
                }
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    showServerNotice("Não foi possível conectar ao AI Office. Verifique a internet e o endereço do servidor. Toque aqui para tentar novamente.");
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame() && response.getStatusCode() >= 500) {
                    showServerNotice("O servidor AI Office encontrou um erro (HTTP " + response.getStatusCode()
                            + "). Tente novamente em instantes. Toque aqui para recarregar.");
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri target = request.getUrl();
                if (sameOrigin(target)) return false;
                if ("https".equalsIgnoreCase(target.getScheme())) {
                    startActivity(new Intent(Intent.ACTION_VIEW, target));
                }
                return true;
            }
        });
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            Uri downloadUri = Uri.parse(url);
            if (!sameOrigin(downloadUri) || !"/api/artifacts/download".equals(downloadUri.getPath())) {
                Toast.makeText(this, "Download bloqueado: origem não reconhecida.", Toast.LENGTH_SHORT).show();
                return;
            }
            String filename = "artifact.txt";
            java.util.regex.Matcher matcher = java.util.regex.Pattern
                    .compile("filename=\"?([^\";]+)").matcher(contentDisposition == null ? "" : contentDisposition);
            if (matcher.find()) filename = matcher.group(1).replaceAll("[^a-zA-Z0-9._-]", "_");
            DownloadManager.Request download = new DownloadManager.Request(downloadUri);
            download.setTitle(filename);
            download.setDescription("Artefato gerado pelo RusStudio AI Office");
            download.setMimeType(mimeType == null ? "text/plain" : mimeType);
            download.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            download.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename);
            enqueueDownload(download, filename);
        });
        root.addView(webView, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
        setContentView(root);
        fitSystemBars(root);
        webView.loadUrl(baseUrl + "/");
    }

    private boolean sameOrigin(Uri target) {
        return "https".equalsIgnoreCase(target.getScheme())
                && serverOrigin.equals(target.getScheme() + "://" + target.getAuthority());
    }

    private void showServerNotice(String message) {
        if (serverNotice != null) {
            serverNotice.setText(message);
            serverNotice.setVisibility(View.VISIBLE);
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else if (webView != null) {
            showConnectionForm("");
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(
                        resultCode == RESULT_OK ? WebChromeClient.FileChooserParams.parseResult(resultCode, data) : null);
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onDestroy() {
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
            filePathCallback = null;
        }
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private void enqueueDownload(DownloadManager.Request request, String filename) {
        if (Build.VERSION.SDK_INT <= 28
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            pendingDownload = request;
            pendingDownloadName = filename;
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, STORAGE_PERMISSION_REQUEST);
            return;
        }
        DownloadManager manager = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
        manager.enqueue(request);
        Toast.makeText(this, "Baixando em Downloads: " + filename, Toast.LENGTH_SHORT).show();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != STORAGE_PERMISSION_REQUEST || pendingDownload == null) return;
        if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            enqueueDownload(pendingDownload, pendingDownloadName);
        } else {
            Toast.makeText(this, "Permissão necessária para salvar o artefato em Downloads.", Toast.LENGTH_LONG).show();
        }
        pendingDownload = null;
        pendingDownloadName = null;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void fitSystemBars(View content) {
        int left = content.getPaddingLeft();
        int top = content.getPaddingTop();
        int right = content.getPaddingRight();
        int bottom = content.getPaddingBottom();
        getWindow().getDecorView().setOnApplyWindowInsetsListener((view, insets) -> {
            int insetLeft;
            int insetTop;
            int insetRight;
            int insetBottom;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars());
                insetLeft = bars.left;
                insetTop = bars.top;
                insetRight = bars.right;
                insetBottom = bars.bottom;
            } else {
                insetLeft = insets.getSystemWindowInsetLeft();
                insetTop = insets.getSystemWindowInsetTop();
                insetRight = insets.getSystemWindowInsetRight();
                insetBottom = insets.getSystemWindowInsetBottom();
            }
            content.setPadding(left + insetLeft, top + insetTop, right + insetRight, bottom + insetBottom);
            return insets;
        });
        getWindow().getDecorView().requestApplyInsets();
    }
}
