package com.digilog.filtermanagement;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.res.Configuration;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * KeyboardPlugin (2026-12-25): a USB RFID reader registers with Android as a
 * hardware keyboard, and Android then hides the on-screen keyboard unless
 * "Show on-screen keyboard" is on (InputMethodService.onEvaluateInputViewShown).
 * An app may not change that setting; this tells the page and opens its screen.
 *
 * JS: status() -> { hardKeyboard, onScreenAllowed (absent = this Android does not say) }, openSettings()
 */
@CapacitorPlugin(name = "KeyboardStatus")
public class KeyboardPlugin extends Plugin {

    /** Settings.Secure.SHOW_IME_WITH_HARD_KEYBOARD, which is not in the public SDK. */
    private static final String SHOW_WITH_HARD_KEYBOARD = "show_ime_with_hard_keyboard";

    @PluginMethod
    public void status(PluginCall call) {
        Configuration c = getContext().getResources().getConfiguration();
        JSObject res = new JSObject();
        // The same test Android uses to hide the on-screen keyboard.
        res.put("hardKeyboard", c.keyboard != Configuration.KEYBOARD_NOKEYS
                && c.hardKeyboardHidden != Configuration.HARDKEYBOARDHIDDEN_YES);
        try {
            res.put("onScreenAllowed", Settings.Secure.getInt(getContext().getContentResolver(), SHOW_WITH_HARD_KEYBOARD, 0) != 0);
        } catch (SecurityException e) {
            // Some Android versions keep hidden settings from apps: left out, the page then says "may".
            com.getcapacitor.Logger.warn("KeyboardStatus", "on-screen keyboard setting not readable: " + e.getMessage());
        }
        call.resolve(res);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            getActivity().startActivity(new Intent(Settings.ACTION_HARD_KEYBOARD_SETTINGS));
        } catch (ActivityNotFoundException e) {
            // Not every tablet has that screen: open Settings itself.
            getActivity().startActivity(new Intent(Settings.ACTION_SETTINGS));
        }
        call.resolve();
    }
}
