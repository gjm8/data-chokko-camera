package com.gjm8.chokkocamera;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.identity.AuthorizationClient;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.ClearTokenRequest;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.Scope;
import java.util.Collections;

/**
 * Google ドライブに置く許可（drive.file）を、Android 公式の仕組み（AuthorizationClient）で取る。
 * getToken({interactive:false}) … 窓を出さずに取れるなら取る。取れなければ {needsLogin:true}
 * getToken({interactive:true})  … 要るときだけ、許可の窓を出す
 * clearToken({token})           … 使えなくなったトークンを、端末の控えから捨てる（次に取り直させる）
 */
@CapacitorPlugin(name = "DriveAuth")
public class DriveAuthPlugin extends Plugin {

    private static final String DRIVE_FILE = "https://www.googleapis.com/auth/drive.file";
    private ActivityResultLauncher<IntentSenderRequest> launcher;
    private PluginCall waiting;

    @Override
    public void load() {
        launcher = bridge.registerForActivityResult(new ActivityResultContracts.StartIntentSenderForResult(), (result) -> {
            PluginCall call = waiting;
            waiting = null;
            if (call == null) return;
            try {
                done(call, client().getAuthorizationResultFromIntent(result.getData()), true);
            } catch (ApiException e) {
                fail(call, e);
            }
        });
    }

    private AuthorizationClient client() {
        return Identity.getAuthorizationClient(getActivity());
    }

    @PluginMethod
    public void getToken(PluginCall call) {
        boolean interactive = Boolean.TRUE.equals(call.getBoolean("interactive", false));
        AuthorizationRequest req = AuthorizationRequest.builder()
            .setRequestedScopes(Collections.singletonList(new Scope(DRIVE_FILE)))
            .build();
        client()
            .authorize(req)
            .addOnSuccessListener((r) -> {
                if (!r.hasResolution()) {
                    done(call, r, false);
                } else if (!interactive || r.getPendingIntent() == null) {
                    JSObject o = new JSObject();
                    o.put("needsLogin", true);
                    call.resolve(o);
                } else {
                    waiting = call;
                    launcher.launch(new IntentSenderRequest.Builder(r.getPendingIntent().getIntentSender()).build());
                }
            })
            .addOnFailureListener((e) -> fail(call, e));
    }

    @PluginMethod
    public void clearToken(PluginCall call) {
        client()
            .clearToken(ClearTokenRequest.builder().setToken(call.getString("token", "")).build())
            .addOnSuccessListener((v) -> call.resolve())
            .addOnFailureListener((e) -> fail(call, e));
    }

    private void done(PluginCall call, AuthorizationResult r, boolean shownWindow) {
        JSObject o = new JSObject();
        o.put("token", r.getAccessToken());
        o.put("shownWindow", shownWindow);
        call.resolve(o);
    }

    private void fail(PluginCall call, Exception e) {
        String code = e instanceof ApiException ? String.valueOf(((ApiException) e).getStatusCode()) : e.getClass().getSimpleName();
        call.reject(String.valueOf(e.getMessage()), code, e);
    }
}
