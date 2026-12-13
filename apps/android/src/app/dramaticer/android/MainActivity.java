package app.dramaticer.android;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Dramaticer 独立 Android 客户端主界面：
 * - 默认打开即启动内置离线 Node 24 + node:sqlite 本地引擎并全屏载入「纸与墨」界面；
 * - 也支持按需切换连接电脑桌面版 / NAS / Docker 局域网配对地址；
 * - 完整支持角色卡/原著/故事包上传、Blob/HTTP 原生导出保存、TTS 音频播放与返回键菜单。
 */
public final class MainActivity extends Activity implements EngineManager.Listener {
    private static final String PREFS_NAME = "dramaticer_android_prefs";
    private static final String KEY_REMOTE_URL = "remote_server_url";
    private static final int REQ_FILE_CHOOSER = 2001;
    private static final String JS_TRY_CLOSE_OVERLAY = "(function(){"
            + "var priority=['#next-command-palette','[data-testid=\"next-palette-dialog\"]',"
            + "'.next-modal-backdrop','[data-overlay-open]','.next-popover','.next-sheet',"
            + "'.next-workbench','dialog[open]','[role=\"dialog\"]:not([hidden])','[aria-modal=\"true\"]:not([hidden])'];"
            + "var isVis=function(el){"
            + "if(!el)return false;"
            + "var st=window.getComputedStyle(el);"
            + "if(st.display==='none'||st.visibility==='hidden')return false;"
            + "var r=el.getBoundingClientRect();"
            + "return r.width>0||r.height>0;"
            + "};"
            + "var top=null;"
            + "for(var p=0;p<priority.length;p++){"
            + "var list=document.querySelectorAll(priority[p]);"
            + "for(var i=list.length-1;i>=0;i--){"
            + "if(isVis(list[i])){top=list[i];break;}"
            + "}"
            + "if(top)break;"
            + "}"
            + "if(!top)return false;"
            + "var target=document.activeElement&&document.activeElement.isConnected"
            + "?document.activeElement:(document.body||document);"
            + "var ev=new KeyboardEvent('keydown',{"
            + "key:'Escape',code:'Escape',keyCode:27,which:27,bubbles:true,cancelable:true"
            + "});"
            + "target.dispatchEvent(ev);"
            + "if(!ev.defaultPrevented){"
            + "var closeBtn=top.querySelector('[data-testid=\"next-workbench-close\"],[data-testid=\"next-entity-quick-card-close\"],[data-testid=\"next-onboarding-wizard-dismiss\"],[aria-label=\"关闭\"]');"
            + "if(closeBtn&&typeof closeBtn.click==='function'){closeBtn.click();}"
            + "else if(top.classList&&(top.classList.contains('next-modal-backdrop')||top.classList.contains('next-workbench-backdrop'))&&typeof top.click==='function'){top.click();}"
            + "else if(top.tagName==='DIALOG'&&top.open&&typeof top.close==='function'){top.close();}"
            + "}"
            + "return true;"
            + "})();";

    private FrameLayout rootLayout;
    private WebView webView;
    private LinearLayout splashOverlay;
    private TextView splashTitle;
    private TextView splashSubtitle;
    private TextView splashStatus;
    private ProgressBar splashProgress;
    private LinearLayout splashActions;

    private ValueCallback<Uri[]> filePathCallback;
    private String activeOrigin = null;
    private String loadedUrl = null;
    private String loadedBaseUrl = null;
    private String remoteUrl = null;
    private LanProxyServer lanProxy = null;
    private String pendingPairUrl = null;
    private String pendingResumePath = null;
    private String webThemeOverride = null;
    private boolean hasCompletedInitialResume = false;
    private final Object shareLock = new Object();
    private SharedImportHelper.StagedImport pendingSharedImport = null;
    private volatile boolean pageOnTrustedOrigin = false;
    private volatile long shareGeneration = 0L;
    private AlertDialog pendingPairDialog = null;

    private final BroadcastReceiver exitReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            finishAffinity();
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        remoteUrl = sanitizeServerUrl(prefs.getString(KEY_REMOTE_URL, null));

        buildLayout();
        setContentView(rootLayout);
        applySystemBarTheme();
        registerExitReceiver();

        handleIncomingIntent(getIntent());
        EngineManager.getInstance().addListener(this);
        bootCurrentMode();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (handleIncomingIntent(intent)) {
            bootCurrentMode();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (!hasCompletedInitialResume) {
            hasCompletedInitialResume = true;
            return;
        }
        if (remoteUrl == null) {
            EngineManager.getInstance().verifyAliveOrRecover(this, this::prepareForEngineRecovery);
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applySystemBarTheme(resolveEffectiveThemeMode(newConfig));
    }

    @Override
    protected void onDestroy() {
        stopLanProxy();
        activeOrigin = null;
        EngineManager.getInstance().removeListener(this);
        try {
            unregisterReceiver(exitReceiver);
        } catch (IllegalArgumentException ignored) {
            // 未注册时忽略
        }
        if (pendingPairDialog != null) {
            pendingPairDialog.dismiss();
            pendingPairDialog = null;
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        synchronized (shareLock) {
            SharedImportHelper.deleteSilently(pendingSharedImport);
            pendingSharedImport = null;
        }
        super.onDestroy();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (webView != null && webView.getVisibility() == View.VISIBLE) {
            webView.evaluateJavascript(JS_TRY_CLOSE_OVERLAY, result -> {
                if (isFinishing() || isDestroyed()) {
                    return;
                }
                if ("true".equals(result)) {
                    return;
                }
                if (webView != null && webView.getVisibility() == View.VISIBLE && webView.canGoBack()) {
                    webView.goBack();
                    return;
                }
                showQuickMenuDialog();
            });
            return;
        }
        showQuickMenuDialog();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE_CHOOSER && filePathCallback != null) {
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    results = new Uri[clip.getItemCount()];
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        results[i] = clip.getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    private boolean isNightMode() {
        return isNightMode(getResources().getConfiguration());
    }

    private static boolean isNightMode(Configuration config) {
        int mask = config.uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mask == Configuration.UI_MODE_NIGHT_YES;
    }

    private String resolveEffectiveThemeMode(Configuration config) {
        if ("oled".equals(webThemeOverride) || "dark".equals(webThemeOverride) || "light".equals(webThemeOverride)) {
            return webThemeOverride;
        }
        return isNightMode(config) ? "dark" : "light";
    }

    private void applySystemBarTheme() {
        applySystemBarTheme(resolveEffectiveThemeMode(getResources().getConfiguration()));
    }

    private void applySystemBarTheme(String themeMode) {
        boolean isOled = "oled".equals(themeMode);
        boolean isDark = isOled || "dark".equals(themeMode);
        int bg = isOled
                ? Color.parseColor("#000000")
                : (isDark ? Color.parseColor("#151412") : Color.parseColor("#F5F0E6"));
        int inkColor = isDark ? Color.parseColor("#ECE7DD") : Color.parseColor("#1E1B18");
        int mutedColor = isDark ? Color.parseColor("#A59D90") : Color.parseColor("#6B6358");
        int accentColor = isDark ? Color.parseColor("#D9634E") : Color.parseColor("#B03A2E");

        Window window = getWindow();
        window.setStatusBarColor(bg);
        window.setNavigationBarColor(bg);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController ctrl = window.getInsetsController();
            if (ctrl != null) {
                int flags = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                ctrl.setSystemBarsAppearance(isDark ? 0 : flags, flags);
            }
        } else {
            @SuppressWarnings("deprecation")
            int vis = isDark ? 0 : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (!isDark && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                //noinspection deprecation
                vis |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
            //noinspection deprecation
            window.getDecorView().setSystemUiVisibility(vis);
        }

        if (rootLayout != null) {
            rootLayout.setBackgroundColor(bg);
        }
        if (webView != null) {
            webView.setBackgroundColor(bg);
        }
        if (splashOverlay != null) {
            splashOverlay.setBackgroundColor(bg);
        }
        if (splashTitle != null) {
            splashTitle.setTextColor(inkColor);
        }
        if (splashSubtitle != null) {
            splashSubtitle.setTextColor(accentColor);
        }
        if (splashStatus != null) {
            splashStatus.setTextColor(mutedColor);
        }
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void buildLayout() {
        boolean night = isNightMode();
        int bgColor = night ? Color.parseColor("#151412") : Color.parseColor("#F5F0E6");
        int inkColor = night ? Color.parseColor("#ECE7DD") : Color.parseColor("#1E1B18");
        int mutedColor = night ? Color.parseColor("#A59D90") : Color.parseColor("#6B6358");
        int accentColor = night ? Color.parseColor("#D9634E") : Color.parseColor("#B03A2E");

        rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(bgColor);
        rootLayout.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                android.graphics.Insets sys = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.ime());
                view.setPadding(sys.left, sys.top, sys.right, sys.bottom);
                return WindowInsets.CONSUMED;
            }
            //noinspection deprecation
            view.setPadding(
                    insets.getSystemWindowInsetLeft(),
                    insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(),
                    insets.getSystemWindowInsetBottom());
            //noinspection deprecation
            return insets.consumeSystemWindowInsets();
        });

        webView = new WebView(this);
        webView.setBackgroundColor(bgColor);
        webView.setVisibility(View.INVISIBLE);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setSupportMultipleWindows(false);

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(webView, false);

        webView.addJavascriptInterface(new DownloadJsBridge(), "DramaticerDownload");
        webView.addJavascriptInterface(new ShareJsBridge(), "DramaticerShare");

        webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            if (url != null && (url.startsWith("http://") || url.startsWith("https://"))) {
                String resolved = resolveSafeDownloadUrl(url, activeOrigin, remoteUrl == null);
                if (resolved == null) {
                    DownloadHelper.notifyError(MainActivity.this, "已拒绝非当前服务的下载链接");
                    return;
                }
                DownloadHelper.downloadHttpUrl(MainActivity.this, resolved, contentDisposition, mimetype);
            } else if (url != null && url.startsWith("data:")) {
                DownloadHelper.saveBase64(
                        MainActivity.this,
                        DownloadHelper.defaultFileNameForMime(mimetype),
                        mimetype,
                        url);
            } else if (url != null && url.startsWith("blob:")) {
                triggerBlobCapture(url, mimetype);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                String[] standardMimes = resolveStandardMimeTypes(params.getAcceptTypes());
                if (standardMimes != null && standardMimes.length > 0) {
                    intent.putExtra(Intent.EXTRA_MIME_TYPES, standardMimes);
                }
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
                try {
                    startActivityForResult(Intent.createChooser(intent, "选择文件"), REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    Toast.makeText(MainActivity.this, "无法打开系统文件选择器", Toast.LENGTH_SHORT).show();
                    return false;
                }
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                String targetOrigin = extractOrigin(uri.toString());
                if (activeOrigin != null && isSameOrigin(uri.toString(), activeOrigin)) {
                    return false;
                }
                String scheme = uri.getScheme();
                if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                        return true;
                    } catch (Exception ignored) {
                        return false;
                    }
                }
                return false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                CookieManager.getInstance().flush();
                if (activeOrigin != null && isSameOrigin(url, activeOrigin)) {
                    pageOnTrustedOrigin = true;
                    injectBlobDownloadHook(view);
                    hideSplash();
                    dispatchPendingSharedImportIfReady();
                } else {
                    pageOnTrustedOrigin = false;
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    String desc = error != null && error.getDescription() != null
                            ? error.getDescription().toString()
                            : "网络不可达";
                    showSplashError("无法连接 Dramaticer 服务：" + desc);
                }
            }
        });

        rootLayout.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));

        // 纸与墨风格原生启动与恢复遮罩
        splashOverlay = new LinearLayout(this);
        splashOverlay.setOrientation(LinearLayout.VERTICAL);
        splashOverlay.setGravity(Gravity.CENTER);
        splashOverlay.setBackgroundColor(bgColor);
        int pad = dp(32);
        splashOverlay.setPadding(pad, pad, pad, pad);

        splashTitle = new TextView(this);
        splashTitle.setText("Dramaticer");
        splashTitle.setTypeface(Typeface.SERIF, Typeface.BOLD);
        splashTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 30);
        splashTitle.setTextColor(inkColor);
        splashTitle.setGravity(Gravity.CENTER);
        splashOverlay.addView(splashTitle);

        splashSubtitle = new TextView(this);
        splashSubtitle.setText("本地叙事工作台");
        splashSubtitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        splashSubtitle.setTextColor(accentColor);
        splashSubtitle.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        subLp.topMargin = dp(6);
        splashOverlay.addView(splashSubtitle, subLp);

        splashProgress = new ProgressBar(this);
        LinearLayout.LayoutParams progLp = new LinearLayout.LayoutParams(dp(36), dp(36));
        progLp.topMargin = dp(28);
        splashOverlay.addView(splashProgress, progLp);

        splashStatus = new TextView(this);
        splashStatus.setText("正在启动本地叙事引擎…");
        splashStatus.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        splashStatus.setTextColor(mutedColor);
        splashStatus.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams statusLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        statusLp.topMargin = dp(16);
        splashOverlay.addView(splashStatus, statusLp);

        splashActions = new LinearLayout(this);
        splashActions.setOrientation(LinearLayout.VERTICAL);
        splashActions.setGravity(Gravity.CENTER);
        splashActions.setVisibility(View.GONE);
        LinearLayout.LayoutParams actLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        actLp.topMargin = dp(24);

        Button retryBtn = new Button(this);
        retryBtn.setText("重新启动 / 重试连接");
        retryBtn.setOnClickListener(v -> {
            if (remoteUrl != null) {
                loadTargetUrl(remoteUrl);
            } else {
                EngineManager.getInstance().restart(this);
            }
        });
        splashActions.addView(retryBtn);

        Button switchBtn = new Button(this);
        switchBtn.setText("切换本地模式 / 电脑局域网配对");
        switchBtn.setOnClickListener(v -> showServerSwitchDialog());
        LinearLayout.LayoutParams swLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        swLp.topMargin = dp(10);
        splashActions.addView(switchBtn, swLp);

        splashOverlay.addView(splashActions, actLp);
        rootLayout.addView(splashOverlay, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
    }

    private void bootCurrentMode() {
        if (remoteUrl != null) {
            String target = pendingPairUrl != null ? pendingPairUrl : remoteUrl;
            pendingPairUrl = null;
            loadTargetUrl(target);
            return;
        }
        pendingPairUrl = null;
        stopLanProxy();
        showSplashLoading("正在启动本地叙事引擎…");
        Intent serviceIntent = new Intent(this, EngineService.class);
        serviceIntent.setAction(EngineService.ACTION_START);
        try {
            startForegroundService(serviceIntent);
        } catch (Exception e) {
            EngineManager.getInstance().ensureStarted(this);
        }
    }

    private void prepareForEngineRecovery() {
        if (isFinishing() || isDestroyed() || remoteUrl != null) {
            return;
        }
        if (webView != null && activeOrigin != null) {
            String currentWebUrl = webView.getUrl();
            if (isSameOrigin(currentWebUrl, activeOrigin)) {
                Uri parsedCurrent = Uri.parse(currentWebUrl);
                String path = parsedCurrent.getEncodedPath();
                String query = parsedCurrent.getEncodedQuery();
                if (path != null && path.startsWith("/")) {
                    pendingResumePath = (query != null && !query.isEmpty())
                            ? (path + "?" + query)
                            : path;
                }
            }
        }
        loadedUrl = null;
        loadedBaseUrl = null;
        showSplashLoading("后台引擎已回收，正在自动恢复…");
        Intent serviceIntent = new Intent(this, EngineService.class);
        serviceIntent.setAction(EngineService.ACTION_START);
        try {
            startForegroundService(serviceIntent);
        } catch (Exception ignored) {
            // EngineManager.verifyAliveOrRecover 已启动拉起流程，服务通知失败不阻断恢复。
        }
    }

    @Override
    public void onEngineStateChanged(EngineManager.State state, String message, String url) {
        if (remoteUrl != null) {
            return;
        }
        switch (state) {
            case EXTRACTING:
            case STARTING:
                showSplashLoading(message);
                break;
            case RUNNING:
                if (url != null && (!url.equals(loadedBaseUrl) || pendingResumePath != null)) {
                    String suffix = pendingResumePath;
                    pendingResumePath = null;
                    loadedBaseUrl = url;
                    String target = (suffix != null && suffix.startsWith("/")) ? (url + suffix) : url;
                    loadTargetUrl(target);
                }
                break;
            case FAILED:
                showSplashError(message);
                break;
            case STOPPED:
                break;
        }
    }

    private void loadTargetUrl(String targetUrl) {
        if (remoteUrl == null) {
            stopLanProxy();
            pageOnTrustedOrigin = false;
            activeOrigin = extractOrigin(targetUrl);
            loadedUrl = targetUrl;
            showSplashLoading("正在打开本地界面…");
            if (webView != null) {
                webView.loadUrl(targetUrl);
            }
            return;
        }
        String upstreamOrigin = extractOrigin(targetUrl);
        if (upstreamOrigin == null || !isSameOrigin(upstreamOrigin, remoteUrl)) {
            showSplashError("配对地址与已确认服务地址不一致");
            return;
        }
        pageOnTrustedOrigin = false;
        String loadUrl = targetUrl;
        if (shouldUseLanProxy(remoteUrl)) {
            if (lanProxy == null) {
                try {
                    lanProxy = LanProxyServer.start(upstreamOrigin);
                } catch (IOException e) {
                    showSplashError("无法启动本机安全代理：" + e.getMessage());
                    return;
                }
            }
            loadUrl = lanProxy.proxyUrl(targetUrl);
        } else {
            stopLanProxy();
        }
        activeOrigin = extractOrigin(loadUrl);
        loadedUrl = loadUrl;
        showSplashLoading("正在连接 " + upstreamOrigin + " …");
        if (webView != null) {
            webView.loadUrl(loadUrl);
        }
    }

    static boolean shouldUseLanProxy(String remoteUrl) {
        return remoteUrl != null && remoteUrl.regionMatches(true, 0, "http://", 0, 7);
    }

    private void stopLanProxy() {
        LanProxyServer proxy = lanProxy;
        lanProxy = null;
        if (proxy != null) {
            proxy.closeAsync();
        }
    }

    private void clearWebStorage() {
        CookieManager.getInstance().removeAllCookies(null);
        CookieManager.getInstance().flush();
        if (webView != null) {
            webView.stopLoading();
            webView.clearCache(true);
            webView.clearHistory();
            webView.clearFormData();
            webView.clearMatches();
            WebStorage.getInstance().deleteAllData();
            webView.loadUrl("about:blank");
        }
    }

    private void showSplashLoading(String msg) {
        splashOverlay.setVisibility(View.VISIBLE);
        splashProgress.setVisibility(View.VISIBLE);
        splashActions.setVisibility(View.GONE);
        splashStatus.setText(msg);
    }

    private void showSplashError(String msg) {
        splashOverlay.setVisibility(View.VISIBLE);
        splashProgress.setVisibility(View.GONE);
        splashActions.setVisibility(View.VISIBLE);
        splashStatus.setText(msg);
    }

    private void hideSplash() {
        if (webView != null) {
            webView.setVisibility(View.VISIBLE);
        }
        splashOverlay.setVisibility(View.GONE);
    }

    private void showQuickMenuDialog() {
        String modeLabel = remoteUrl == null
                ? "当前：手机本地离线引擎"
                : "当前：局域网/远程（" + activeOrigin + "）";
        CharSequence[] items = new CharSequence[]{
                "切换本地引擎 / 电脑局域网配对",
                "刷新当前页面",
                "重启手机本地引擎",
                "退出 Dramaticer（关闭后台引擎）"
        };
        new AlertDialog.Builder(this)
                .setTitle(modeLabel)
                .setItems(items, (dialog, which) -> {
                    if (which == 0) {
                        showServerSwitchDialog();
                    } else if (which == 1 && webView != null) {
                        webView.reload();
                    } else if (which == 2) {
                        setRemoteUrl(null);
                        loadedUrl = null;
                        loadedBaseUrl = null;
                        pendingResumePath = null;
                        EngineManager.getInstance().restart(this);
                    } else if (which == 3) {
                        Intent stopIntent = new Intent(this, EngineService.class);
                        stopIntent.setAction(EngineService.ACTION_STOP);
                        startService(stopIntent);
                        finishAffinity();
                    }
                })
                .setNegativeButton("继续游玩", null)
                .show();
    }

    private void showServerSwitchDialog() {
        EditText input = new EditText(this);
        input.setHint("留空使用手机本地离线引擎，或粘贴电脑配对链接");
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        if (remoteUrl != null) {
            input.setText(remoteUrl);
        }
        int pad = dp(16);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(pad, pad, pad, dp(4));
        box.addView(input);

        new AlertDialog.Builder(this)
                .setTitle("切换运行模式")
                .setMessage("默认直接在手机本地离线运行；也可粘贴电脑「设置 · 局域网联机」生成的配对链接（例如 http://192.168.1.8:8787/login?pair=... 或 dramaticer://pair?...）。")
                .setView(box)
                .setPositiveButton("连接此地址", (d, w) -> {
                    String raw = input.getText().toString().trim();
                    if (raw.isEmpty()) {
                        setRemoteUrl(null);
                        pendingPairUrl = null;
                        loadedUrl = null;
                        loadedBaseUrl = null;
                        pendingResumePath = null;
                        bootCurrentMode();
                        return;
                    }
                    ParsedServerTarget parsed = parsePairingOrServerUri(raw);
                    if (parsed == null) {
                        Toast.makeText(this, "地址无效，请以 http://、https:// 或 dramaticer://pair 开头", Toast.LENGTH_LONG).show();
                        return;
                    }
                    setRemoteUrl(parsed.origin);
                    pendingPairUrl = parsed.pairUrl;
                    loadedUrl = null;
                    loadedBaseUrl = null;
                    pendingResumePath = null;
                    bootCurrentMode();
                })
                .setNeutralButton("切回手机本地离线", (d, w) -> {
                    setRemoteUrl(null);
                    pendingPairUrl = null;
                    loadedUrl = null;
                    loadedBaseUrl = null;
                    pendingResumePath = null;
                    bootCurrentMode();
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void setRemoteUrl(String next) {
        boolean changed = remoteUrl == null ? next != null : !remoteUrl.equals(next);
        remoteUrl = next;
        if (changed) {
            stopLanProxy();
            clearWebStorage();
        }
        SharedPreferences.Editor ed = getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit();
        if (next == null) {
            ed.remove(KEY_REMOTE_URL);
        } else {
            ed.putString(KEY_REMOTE_URL, next);
        }
        ed.apply();
    }

    private boolean handleIncomingIntent(Intent intent) {
        if (intent == null) return false;
        Uri data = intent.getData();
        if (data != null && "dramaticer".equalsIgnoreCase(data.getScheme())) {
            ParsedServerTarget parsed = parseDeepLinkPairUri(data);
            if (parsed == null) return false;
            if (requiresDeepLinkPairConfirmation(parsed.origin, remoteUrl)) {
                showDeepLinkPairConfirmDialog(parsed);
                return false;
            }
            pendingPairUrl = parsed.pairUrl;
            loadedUrl = null;
            loadedBaseUrl = null;
            pendingResumePath = null;
            return true;
        }
        Uri sharedUri = SharedImportHelper.extractSharedUri(intent);
        if (sharedUri != null) {
            stageSharedImportAsync(sharedUri, intent.getType());
        }
        return false;
    }

    static boolean requiresDeepLinkPairConfirmation(String targetOrigin, String currentRemoteUrl) {
        if (targetOrigin == null) return false;
        if (currentRemoteUrl != null && isSameOrigin(targetOrigin, currentRemoteUrl)) {
            return false;
        }
        return true;
    }

    private void showDeepLinkPairConfirmDialog(final ParsedServerTarget parsed) {
        if (isFinishing() || isDestroyed() || parsed == null) {
            return;
        }
        if (pendingPairDialog != null) {
            pendingPairDialog.dismiss();
            pendingPairDialog = null;
        }
        pendingPairDialog = new AlertDialog.Builder(this)
                .setTitle("确认切换配对服务")
                .setMessage("外部配对链接请求将客户端切换并连接至：\n\n"
                        + parsed.origin
                        + "\n\n非本机来源可能影响数据与凭据安全，确认连接该地址吗？")
                .setPositiveButton("确认连接", (d, w) -> {
                    pendingPairDialog = null;
                    setRemoteUrl(parsed.origin);
                    pendingPairUrl = parsed.pairUrl;
                    loadedUrl = null;
                    loadedBaseUrl = null;
                    pendingResumePath = null;
                    bootCurrentMode();
                })
                .setNegativeButton("取消", (d, w) -> pendingPairDialog = null)
                .setOnCancelListener(d -> pendingPairDialog = null)
                .show();
    }

    private static final class ParsedServerTarget {
        final String origin;
        final String pairUrl;

        ParsedServerTarget(String origin, String pairUrl) {
            this.origin = origin;
            this.pairUrl = pairUrl;
        }
    }

    private static ParsedServerTarget parsePairingOrServerUri(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return null;
        Uri parsed = Uri.parse(trimmed);
        if ("dramaticer".equalsIgnoreCase(parsed.getScheme())) {
            return parseDeepLinkPairUri(parsed);
        }
        String sanitized = sanitizeServerUrl(trimmed);
        if (sanitized == null) return null;
        String origin = extractOrigin(sanitized);
        if (origin == null) return null;
        String code = firstNonEmpty(
                parsed.getQueryParameter("pair"),
                parsed.getQueryParameter("code"),
                parsed.getQueryParameter("token"));
        if (code != null) {
            return new ParsedServerTarget(origin, origin + "/login?pair=" + Uri.encode(code));
        }
        return new ParsedServerTarget(origin, null);
    }

    private static ParsedServerTarget parseDeepLinkPairUri(Uri data) {
        if (data == null || !"dramaticer".equalsIgnoreCase(data.getScheme())) {
            return null;
        }
        String host = data.getHost();
        if (host != null && !host.isEmpty() && !"pair".equalsIgnoreCase(host)) {
            return null;
        }
        String rawBaseUrl = firstNonEmpty(
                data.getQueryParameter("url"),
                data.getQueryParameter("origin"));
        if (rawBaseUrl == null) {
            String targetHost = firstNonEmpty(data.getQueryParameter("host"));
            if (targetHost != null) {
                String targetScheme = firstNonEmpty(data.getQueryParameter("scheme"));
                if (!"http".equalsIgnoreCase(targetScheme) && !"https".equalsIgnoreCase(targetScheme)) {
                    targetScheme = "http";
                }
                String targetPort = firstNonEmpty(data.getQueryParameter("port"));
                rawBaseUrl = targetPort != null
                        ? targetScheme.toLowerCase(Locale.ROOT) + "://" + targetHost + ":" + targetPort
                        : targetScheme.toLowerCase(Locale.ROOT) + "://" + targetHost;
            }
        }
        String baseUrl = sanitizeServerUrl(rawBaseUrl);
        if (baseUrl == null) return null;
        String origin = extractOrigin(baseUrl);
        if (origin == null) return null;

        String code = firstNonEmpty(
                data.getQueryParameter("pair"),
                data.getQueryParameter("code"),
                data.getQueryParameter("token"));
        if (code == null) {
            Uri embedded = Uri.parse(baseUrl);
            code = firstNonEmpty(
                    embedded.getQueryParameter("pair"),
                    embedded.getQueryParameter("code"),
                    embedded.getQueryParameter("token"));
        }
        if (code != null) {
            return new ParsedServerTarget(origin, origin + "/login?pair=" + Uri.encode(code));
        }
        return new ParsedServerTarget(origin, null);
    }

    private static String firstNonEmpty(String... values) {
        if (values == null) return null;
        for (String v : values) {
            if (v != null) {
                String trimmed = v.trim();
                if (!trimmed.isEmpty()) {
                    return trimmed;
                }
            }
        }
        return null;
    }

    private void stageSharedImportAsync(final Uri uri, final String intentMime) {
        final Context appCtx = getApplicationContext();
        final long gen = ++shareGeneration;
        Thread worker = new Thread(() -> {
            SharedImportHelper.StagedImport staged =
                    SharedImportHelper.stageFromUri(appCtx, uri, intentMime);
            synchronized (shareLock) {
                if (gen != shareGeneration) {
                    SharedImportHelper.deleteSilently(staged);
                    return;
                }
                SharedImportHelper.deleteSilently(pendingSharedImport);
                pendingSharedImport = staged;
            }
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) {
                    return;
                }
                if (pageOnTrustedOrigin && webView != null) {
                    dispatchPendingSharedImportIfReady();
                } else if (staged.error != null) {
                    Toast.makeText(MainActivity.this, staged.error, Toast.LENGTH_LONG).show();
                }
            });
        }, "dramaticer-share-stage");
        worker.setDaemon(true);
        worker.start();
    }

    private void dispatchPendingSharedImportIfReady() {
        if (!pageOnTrustedOrigin || webView == null) {
            return;
        }
        boolean hasPending;
        synchronized (shareLock) {
            hasPending = pendingSharedImport != null;
        }
        if (hasPending) {
            webView.evaluateJavascript(
                    "(function(){window.dispatchEvent(new CustomEvent('dramaticer:shared-import'));})();",
                    null);
        }
    }

    private void registerExitReceiver() {
        IntentFilter filter = new IntentFilter(EngineService.BROADCAST_EXIT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(exitReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(exitReceiver, filter);
        }
    }

    private void injectBlobDownloadHook(WebView view) {
        String js = "(function(){"
                + "if(window.__dramaticerDlHooked||!window.DramaticerDownload)return;"
                + "window.__dramaticerDlHooked=true;"
                + "var reportErr=function(msg){"
                + "try{window.DramaticerDownload.notifyDownloadError(String(msg||'导出文件失败，请重试'));}catch(_e){}"
                + "};"
                + "document.addEventListener('click',function(ev){"
                + "var a=ev.target&&ev.target.closest?ev.target.closest('a[download]'):null;"
                + "if(!a||!a.href)return;"
                + "var fname=a.getAttribute('download')||'';"
                + "if(a.href.startsWith('http://')||a.href.startsWith('https://')){"
                + "if(typeof window.DramaticerDownload.downloadUrl==='function'){"
                + "ev.preventDefault();"
                + "window.DramaticerDownload.downloadUrl(a.href,fname);"
                + "}"
                + "return;"
                + "}"
                + "if(!a.href.startsWith('blob:'))return;"
                + "ev.preventDefault();"
                + "fetch(a.href).then(function(r){"
                + "if(!r.ok)throw new Error('读取导出数据失败（HTTP '+r.status+'）');"
                + "return r.blob();"
                + "}).then(function(b){"
                + "var fr=new FileReader();"
                + "fr.onloadend=function(){"
                + "if(fr.error||!fr.result){reportErr('读取导出文件失败');return;}"
                + "window.DramaticerDownload.saveBase64(fname,b.type||'application/octet-stream',String(fr.result));"
                + "};"
                + "fr.onerror=function(){reportErr('读取导出文件失败');};"
                + "fr.readAsDataURL(b);"
                + "}).catch(function(err){reportErr(err&&err.message?err.message:'导出文件失败，请重试');});"
                + "},true);"
                + "var syncTheme=function(){"
                + "if(typeof window.DramaticerDownload.syncSystemBarTheme!=='function')return;"
                + "var root=document.documentElement;"
                + "var mode=root.dataset.oled==='1'?'oled':(root.dataset.theme||'auto');"
                + "window.DramaticerDownload.syncSystemBarTheme(mode);"
                + "};"
                + "try{"
                + "syncTheme();"
                + "new MutationObserver(syncTheme).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme','data-oled']});"
                + "window.addEventListener('dramaticer:theme',syncTheme);"
                + "}catch(_e){}"
                + "})();";
        view.evaluateJavascript(js, null);
    }

    private void triggerBlobCapture(String blobUrl, String mimeType) {
        if (webView == null) return;
        String safeUrl = blobUrl.replace("\\", "\\\\").replace("'", "\\'");
        String safeMime = (mimeType == null ? "application/octet-stream" : mimeType).replace("'", "");
        String fallbackName = DownloadHelper.defaultFileNameForMime(safeMime).replace("'", "");
        String js = "(function(){"
                + "var reportErr=function(msg){"
                + "try{window.DramaticerDownload.notifyDownloadError(String(msg||'导出文件失败，请重试'));}catch(_e){}"
                + "};"
                + "fetch('" + safeUrl + "').then(function(r){"
                + "if(!r.ok)throw new Error('读取导出数据失败（HTTP '+r.status+'）');"
                + "return r.blob();"
                + "}).then(function(b){"
                + "var fr=new FileReader();"
                + "fr.onloadend=function(){"
                + "if(fr.error||!fr.result){reportErr('读取导出文件失败');return;}"
                + "window.DramaticerDownload.saveBase64('" + fallbackName + "',b.type||'" + safeMime + "',String(fr.result));"
                + "};"
                + "fr.onerror=function(){reportErr('读取导出文件失败');};"
                + "fr.readAsDataURL(b);"
                + "}).catch(function(err){reportErr(err&&err.message?err.message:'导出文件失败，请重试');});"
                + "})();";
        webView.evaluateJavascript(js, null);
    }

    private final class DownloadJsBridge {
        @JavascriptInterface
        public void saveBase64(String fileName, String mimeType, String dataUrlOrBase64) {
            DownloadHelper.saveBase64(
                    MainActivity.this,
                    cleanJsString(fileName),
                    cleanJsString(mimeType),
                    cleanJsString(dataUrlOrBase64));
        }

        @JavascriptInterface
        public void downloadUrl(String url, String suggestedFilename) {
            String resolved = resolveSafeDownloadUrl(
                    cleanJsString(url), activeOrigin, remoteUrl == null);
            if (resolved == null) {
                DownloadHelper.notifyError(MainActivity.this, "已拒绝非当前服务的下载链接");
                return;
            }
            DownloadHelper.downloadHttpUrl(
                    MainActivity.this,
                    resolved,
                    null,
                    null,
                    cleanJsString(suggestedFilename));
        }

        @JavascriptInterface
        public void notifyDownloadError(String message) {
            DownloadHelper.notifyError(MainActivity.this, cleanJsString(message));
        }

        @JavascriptInterface
        public void syncSystemBarTheme(String themeMode) {
            final String normalized = normalizeWebThemeMode(cleanJsString(themeMode));
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                webThemeOverride = normalized;
                applySystemBarTheme();
            });
        }
    }

    private final class ShareJsBridge {
        @JavascriptInterface
        public String consumePendingImport() {
            if (!pageOnTrustedOrigin) {
                return null;
            }
            SharedImportHelper.StagedImport staged;
            synchronized (shareLock) {
                staged = pendingSharedImport;
                pendingSharedImport = null;
            }
            return SharedImportHelper.consumeToJsonAndCleanup(staged);
        }
    }

    private static String cleanJsString(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty() || "undefined".equals(trimmed) || "null".equals(trimmed)) {
            return null;
        }
        return raw;
    }

    static String normalizeWebThemeMode(String raw) {
        if (raw == null) return null;
        String lower = raw.trim().toLowerCase(Locale.ROOT);
        if ("oled".equals(lower)) return "oled";
        if ("dark".equals(lower)) return "dark";
        if ("light".equals(lower) || "paper".equals(lower)) return "light";
        return null;
    }

    static boolean isLoopbackHost(String host) {
        if (host == null) return false;
        String lower = host.trim().toLowerCase(Locale.ROOT);
        return "127.0.0.1".equals(lower)
                || "localhost".equals(lower)
                || "::1".equals(lower)
                || "[::1]".equals(lower);
    }

    /**
     * 仅放行同源（activeOrigin）或本地模式下的本机回环 http/https 下载链接，防止页面脚本借原生桥向任意第三方发请求。
     */
    static String resolveSafeDownloadUrl(
            String rawUrl, String currentActiveOrigin, boolean allowLoopback) {
        if (rawUrl == null) return null;
        String trimmed = rawUrl.trim();
        if (trimmed.isEmpty()) return null;
        if (trimmed.startsWith("//")) return null;
        if (trimmed.startsWith("/")) {
            if (currentActiveOrigin == null || currentActiveOrigin.isEmpty()) {
                return null;
            }
            trimmed = currentActiveOrigin + trimmed;
        }
        Uri parsed = Uri.parse(trimmed);
        String scheme = parsed.getScheme();
        String host = parsed.getHost();
        if ((!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme))
                || host == null || host.trim().isEmpty()) {
            return null;
        }
        if (parsed.getUserInfo() != null) {
            return null;
        }
        if (currentActiveOrigin != null && isSameOrigin(trimmed, currentActiveOrigin)) {
            return trimmed;
        }
        if (allowLoopback && isLoopbackHost(host)) {
            return trimmed;
        }
        return null;
    }

    /**
     * 仅当全部 acceptTypes 均为标准 MIME（含单个 '/'、非通配符、且不含 .charx/.jsonl/.sqlite/.db/.zip 等自定义扩展名）
     * 时才返回过滤数组；否则返回 null 以维持全类型匹配，避免安卓文件选择器将自定义格式置灰。
     */
    static String[] resolveStandardMimeTypes(String[] acceptTypes) {
        if (acceptTypes == null || acceptTypes.length == 0) {
            return null;
        }
        List<String> normalized = new ArrayList<>();
        for (String raw : acceptTypes) {
            if (raw == null) continue;
            String item = raw.trim();
            if (item.isEmpty()) continue;
            String lower = item.toLowerCase(Locale.ROOT);
            if (lower.startsWith(".")
                    || "*/*".equals(lower)
                    || lower.contains(".charx")
                    || lower.contains(".jsonl")
                    || lower.contains(".sqlite")
                    || lower.contains(".db")
                    || lower.contains(".zip")) {
                return null;
            }
            int slash = item.indexOf('/');
            if (slash <= 0 || slash != item.lastIndexOf('/') || slash == item.length() - 1) {
                return null;
            }
            normalized.add(item);
        }
        return normalized.isEmpty() ? null : normalized.toArray(new String[0]);
    }

    private static String sanitizeServerUrl(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return null;
        Uri parsed = Uri.parse(trimmed);
        String scheme = parsed.getScheme();
        String host = parsed.getHost();
        if ((!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme))
                || host == null || host.trim().isEmpty()) {
            return null;
        }
        return trimmed;
    }

    static boolean isSameOrigin(String urlStr, String originStr) {
        if (urlStr == null || originStr == null) return false;
        Uri u = Uri.parse(urlStr);
        Uri o = Uri.parse(originStr);
        String uScheme = u.getScheme();
        String oScheme = o.getScheme();
        String uHost = u.getHost();
        String oHost = o.getHost();
        if (uScheme == null || oScheme == null || uHost == null || oHost == null) {
            return false;
        }
        if (!uScheme.equalsIgnoreCase(oScheme) || !uHost.equalsIgnoreCase(oHost)) {
            return false;
        }
        return normalizeOriginPort(uScheme, u.getPort()) == normalizeOriginPort(oScheme, o.getPort());
    }

    private static int normalizeOriginPort(String scheme, int port) {
        if (port > 0) return port;
        if ("http".equalsIgnoreCase(scheme)) return 80;
        if ("https".equalsIgnoreCase(scheme)) return 443;
        return -1;
    }

    private static String extractOrigin(String urlStr) {
        if (urlStr == null) return null;
        Uri parsed = Uri.parse(urlStr);
        String scheme = parsed.getScheme();
        String host = parsed.getHost();
        if (scheme == null || host == null) return null;
        int port = parsed.getPort();
        String normScheme = scheme.toLowerCase(Locale.ROOT);
        String normHost = host.toLowerCase(Locale.ROOT);
        return port > 0 ? (normScheme + "://" + normHost + ":" + port) : (normScheme + "://" + normHost);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
