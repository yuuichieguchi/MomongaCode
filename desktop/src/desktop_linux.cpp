#include "server_launcher.hpp"

#include <gtk/gtk.h>
#include <webkit2/webkit2.h>

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>

namespace {

momonga_desktop::ServerLauncher g_launcher;
GtkWidget* g_window = nullptr;
WebKitWebView* g_webview = nullptr;
int g_active_bots = 0;
int g_pending_approvals = 0;

std::string json_escape(const std::string& s) {
    std::string out = "\"";
    for (unsigned char c : s) {
        switch (c) {
            case '\\': out += "\\\\"; break;
            case '"':  out += "\\\""; break;
            case '\n': out += "\\n";  break;
            case '\r': out += "\\r";  break;
            case '\t': out += "\\t";  break;
            default: out += static_cast<char>(c); break;
        }
    }
    out += "\"";
    return out;
}

std::filesystem::path autostart_path() {
    const char* home = std::getenv("HOME");
    return std::filesystem::path(home ? home : ".") / ".config" / "autostart" / "momongacode.desktop";
}

bool get_launch_at_login() {
    return std::filesystem::exists(autostart_path());
}

bool set_launch_at_login(bool enabled) {
    auto p = autostart_path();
    if (!enabled) {
        std::error_code ec;
        std::filesystem::remove(p, ec);
        return false;
    }
    std::error_code ec;
    std::filesystem::create_directories(p.parent_path(), ec);
    std::ofstream out(p);
    if (!out) return false;
    out << "[Desktop Entry]\n"
        << "Type=Application\n"
        << "Name=MomongaCode\n"
        << "Exec=MomongaDesktop --minimized\n"
        << "X-GNOME-Autostart-enabled=true\n";
    return true;
}

void on_bridge_message(WebKitUserContentManager*, WebKitJavascriptResult* js_res, gpointer) {
    JSCValue* val = webkit_javascript_result_get_js_value(js_res);
    if (!val || !jsc_value_is_object(val)) return;

    JSCValue* act_v = jsc_value_object_get_property(val, "action");
    gchar* act_s = act_v ? jsc_value_to_string(act_v) : nullptr;
    std::string action = act_s ? act_s : "";
    g_free(act_s);
    if (act_v) g_object_unref(act_v);

    if (action == "pickFolder") {
        JSCValue* id_v = jsc_value_object_get_property(val, "id");
        gchar* id_s = id_v ? jsc_value_to_string(id_v) : g_strdup("0");
        if (id_v) g_object_unref(id_v);
        GtkWidget* dlg = gtk_file_chooser_dialog_new(
            "Open Folder",
            GTK_WINDOW(g_window),
            GTK_FILE_CHOOSER_ACTION_SELECT_FOLDER,
            "_Cancel", GTK_RESPONSE_CANCEL,
            "_Open", GTK_RESPONSE_ACCEPT,
            nullptr);
        std::string js;
        if (gtk_dialog_run(GTK_DIALOG(dlg)) == GTK_RESPONSE_ACCEPT) {
            gchar* folder = gtk_file_chooser_get_filename(GTK_FILE_CHOOSER(dlg));
            js = "window.__momongaBridgeReply(" + json_escape(id_s ? id_s : "0") + "," + json_escape(folder ? folder : "") + ");";
            g_free(folder);
        } else {
            js = "window.__momongaBridgeReply(" + json_escape(id_s ? id_s : "0") + ",null);";
        }
        gtk_widget_destroy(dlg);
        g_free(id_s);
        webkit_web_view_run_javascript(g_webview, js.c_str(), nullptr, nullptr, nullptr);
    } else if (action == "openExternal") {
        JSCValue* url_v = jsc_value_object_get_property(val, "url");
        gchar* url_s = url_v ? jsc_value_to_string(url_v) : nullptr;
        if (url_s && (std::strncmp(url_s, "https://", 8) == 0 || std::strncmp(url_s, "http://", 7) == 0)) {
            gtk_show_uri_on_window(GTK_WINDOW(g_window), url_s, GDK_CURRENT_TIME, nullptr);
        }
        g_free(url_s);
        if (url_v) g_object_unref(url_v);
    } else if (action == "copyText") {
        JSCValue* txt_v = jsc_value_object_get_property(val, "text");
        gchar* txt_s = txt_v ? jsc_value_to_string(txt_v) : nullptr;
        GtkClipboard* cb = gtk_clipboard_get(GDK_SELECTION_CLIPBOARD);
        if (cb) {
            gtk_clipboard_set_text(cb, txt_s ? txt_s : "", -1);
            gtk_clipboard_store(cb);
        }
        g_free(txt_s);
        if (txt_v) g_object_unref(txt_v);
    } else if (action == "setBotBadge") {
        JSCValue* ab = jsc_value_object_get_property(val, "activeBots");
        JSCValue* pa = jsc_value_object_get_property(val, "pendingApprovals");
        if (ab) { g_active_bots = static_cast<int>(jsc_value_to_int32(ab)); g_object_unref(ab); }
        if (pa) { g_pending_approvals = static_cast<int>(jsc_value_to_int32(pa)); g_object_unref(pa); }
    } else if (action == "getLaunchAtLogin" || action == "setLaunchAtLogin") {
        JSCValue* id_v = jsc_value_object_get_property(val, "id");
        gchar* id_s = id_v ? jsc_value_to_string(id_v) : g_strdup("0");
        if (id_v) g_object_unref(id_v);
        bool saved = action == "getLaunchAtLogin" ? get_launch_at_login() : false;
        if (action == "setLaunchAtLogin") {
            JSCValue* en_v = jsc_value_object_get_property(val, "enabled");
            saved = set_launch_at_login(en_v && jsc_value_to_boolean(en_v));
            if (en_v) g_object_unref(en_v);
        }
        std::string js = "window.__momongaBridgeReply(" + json_escape(id_s ? id_s : "0") + "," + (saved ? "true" : "false") + ");";
        g_free(id_s);
        webkit_web_view_run_javascript(g_webview, js.c_str(), nullptr, nullptr, nullptr);
    } else if (action == "restartServer") {
        std::string err;
        if (g_launcher.start(err, 25000)) {
            webkit_web_view_load_uri(g_webview, g_launcher.tokenized_url().c_str());
        }
    }
}

gboolean on_delete_event(GtkWidget* widget, GdkEvent*, gpointer) {
    if (g_active_bots > 0) {
        gtk_widget_hide(widget);
        return TRUE;
    }
    return FALSE;
}

} // namespace

int main(int argc, char** argv) {
    for (int i = 1; i < argc; ++i) {
        if (std::strcmp(argv[i], "--smoke-test") == 0) {
            return momonga_desktop::ServerLauncher::run_smoke_test();
        }
    }
    gtk_init(&argc, &argv);
    g_window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_title(GTK_WINDOW(g_window), "MomongaCode");
    gtk_window_set_default_size(GTK_WINDOW(g_window), 1280, 820);
    g_signal_connect(g_window, "delete-event", G_CALLBACK(on_delete_event), nullptr);
    g_signal_connect(g_window, "destroy", G_CALLBACK(gtk_main_quit), nullptr);

    WebKitUserContentManager* ucm = webkit_user_content_manager_new();
    webkit_user_content_manager_register_script_message_handler(ucm, "momongaBridge");
    g_signal_connect(ucm, "script-message-received::momongaBridge", G_CALLBACK(on_bridge_message), nullptr);

    const char* bridge_js =
        "(function(){if(window.momongaDesktop)return;var p={},s=1;"
        "window.__momongaBridgeReply=function(i,v){var f=p[i];if(f){delete p[i];f(v);}};"
        "window.momongaDesktop={isDesktop:true,platform:'linux',"
        "pickFolder:function(init){return new Promise(function(r){var i=String(s++);p[i]=r;window.webkit.messageHandlers.momongaBridge.postMessage({action:'pickFolder',id:i,initialPath:init||''});});},"
        "openExternal:function(u){window.webkit.messageHandlers.momongaBridge.postMessage({action:'openExternal',url:String(u||'')});},"
        "revealPath:function(){},"
        "copyText:function(t){window.webkit.messageHandlers.momongaBridge.postMessage({action:'copyText',text:String(t||'')});return true;},"
        "notify:function(){},"
        "setBotBadge:function(a,b){window.webkit.messageHandlers.momongaBridge.postMessage({action:'setBotBadge',activeBots:Number(a||0),pendingApprovals:Number(b||0)});},"
        "setLaunchAtLogin:function(e){return new Promise(function(r){var i=String(s++);p[i]=r;window.webkit.messageHandlers.momongaBridge.postMessage({action:'setLaunchAtLogin',id:i,enabled:Boolean(e)});});},"
        "getLaunchAtLogin:function(){return new Promise(function(r){var i=String(s++);p[i]=r;window.webkit.messageHandlers.momongaBridge.postMessage({action:'getLaunchAtLogin',id:i});});},"
        "restartServer:function(){window.webkit.messageHandlers.momongaBridge.postMessage({action:'restartServer'});}};"
        "})();";
    WebKitUserScript* script = webkit_user_script_new(bridge_js, WEBKIT_USER_CONTENT_INJECT_TOP_FRAME, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, nullptr, nullptr);
    webkit_user_content_manager_add_script(ucm, script);
    webkit_user_script_unref(script);

    g_webview = WEBKIT_WEB_VIEW(webkit_web_view_new_with_user_content_manager(ucm));
    gtk_container_add(GTK_CONTAINER(g_window), GTK_WIDGET(g_webview));
    gtk_widget_show_all(g_window);

    std::string err;
    if (g_launcher.start(err, 25000)) {
        webkit_web_view_load_uri(g_webview, g_launcher.tokenized_url().c_str());
    } else {
        std::string html = "<html><body style='background:#0d1117;color:#f0f6fc;font-family:sans-serif;padding:32px'><h2>MomongaCode failed to start</h2><p>" + err + "</p></body></html>";
        webkit_web_view_load_html(g_webview, html.c_str(), nullptr);
    }

    gtk_main();
    g_launcher.stop();
    return 0;
}
