package com.gjm8.chokkocamera;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(DriveAuthPlugin.class);
        super.onCreate(savedInstanceState);
        // 戻るキー: ページの中で1つ前に戻れるなら戻す（確認画面・設定などを閉じる。js/ui/nav.js）。戻れなければ、いつもどおりアプリを閉じる
        // Capacitor の基本の作りには、これが無い（無いと、どの画面でも戻るキーでアプリが閉じる。2026-12-09 Xperia で確かめた）
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView wv = getBridge() != null ? getBridge().getWebView() : null;
                if (wv != null && wv.canGoBack()) {
                    wv.goBack();
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    setEnabled(true);
                }
            }
        });
    }
}
