#include "server_launcher.hpp"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <random>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#if defined(_WIN32)
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <bcrypt.h>
#pragma comment(lib, "ws2_32.lib")
#pragma comment(lib, "bcrypt.lib")
#else
#include <arpa/inet.h>
#include <csignal>
#include <fcntl.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <mach-o/dyld.h>
#elif defined(__linux__)
#include <sys/prctl.h>
#endif
#endif

namespace momonga_desktop {
namespace {

namespace fs = std::filesystem;

std::string executable_path() {
#if defined(_WIN32)
    wchar_t buf[MAX_PATH] = {};
    DWORD n = GetModuleFileNameW(nullptr, buf, MAX_PATH);
    return (n > 0) ? fs::path(std::wstring(buf, n)).string() : std::string();
#elif defined(__APPLE__)
    uint32_t sz = 0;
    _NSGetExecutablePath(nullptr, &sz);
    std::string buf(sz + 1, '\0');
    if (_NSGetExecutablePath(buf.data(), &sz) == 0) {
        buf.resize(std::strlen(buf.c_str()));
        std::error_code ec;
        auto c = fs::weakly_canonical(buf, ec);
        return (!ec && !c.empty()) ? c.string() : buf;
    }
    return {};
#else
    char buf[4096] = {};
    ssize_t n = ::readlink("/proc/self/exe", buf, sizeof(buf) - 1);
    return (n > 0) ? std::string(buf, static_cast<std::size_t>(n)) : std::string();
#endif
}

bool is_exec_file(const fs::path& p) {
    std::error_code ec;
    if (!fs::exists(p, ec) || !fs::is_regular_file(p, ec)) return false;
#if defined(_WIN32)
    return true;
#else
    return ::access(p.c_str(), X_OK) == 0;
#endif
}

int parse_http_status(const std::string& raw) {
    size_t sp = raw.find(' ');
    if (sp == std::string::npos || sp + 4 > raw.size()) return 0;
    return std::atoi(raw.c_str() + sp + 1);
}

std::string parse_http_body(const std::string& raw) {
    size_t pos = raw.find("\r\n\r\n");
    if (pos == std::string::npos) return {};
    return raw.substr(pos + 4);
}

int json_int_field(const std::string& json, const char* key, int fallback = 0) {
    const std::string needle = std::string("\"") + key + "\"";
    size_t pos = json.find(needle);
    if (pos == std::string::npos) return fallback;
    pos = json.find(':', pos + needle.size());
    if (pos == std::string::npos) return fallback;
    ++pos;
    while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t')) ++pos;
    return std::atoi(json.c_str() + pos);
}

bool json_bool_field(const std::string& json, const char* key, bool fallback = false) {
    const std::string needle = std::string("\"") + key + "\"";
    size_t pos = json.find(needle);
    if (pos == std::string::npos) return fallback;
    pos = json.find(':', pos + needle.size());
    if (pos == std::string::npos) return fallback;
    ++pos;
    while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t')) ++pos;
    if (json.compare(pos, 4, "true") == 0) return true;
    if (json.compare(pos, 5, "false") == 0) return false;
    return fallback;
}

} // namespace

ServerLauncher::~ServerLauncher() {
    stop();
}

std::string ServerLauncher::generate_token_hex(std::size_t bytes) {
    std::vector<unsigned char> buf(bytes, 0);
#if defined(_WIN32)
    BCryptGenRandom(nullptr, buf.data(), static_cast<ULONG>(buf.size()), BCRYPT_USE_SYSTEM_PREFERRED_RNG);
#else
    int fd = ::open("/dev/urandom", O_RDONLY);
    if (fd >= 0) {
        std::size_t off = 0;
        while (off < buf.size()) {
            ssize_t n = ::read(fd, buf.data() + off, buf.size() - off);
            if (n <= 0) break;
            off += static_cast<std::size_t>(n);
        }
        ::close(fd);
    } else {
        std::random_device rd;
        for (auto& b : buf) b = static_cast<unsigned char>(rd() & 0xff);
    }
#endif
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out;
    out.reserve(bytes * 2);
    for (unsigned char b : buf) {
        out.push_back(kHex[(b >> 4) & 0x0f]);
        out.push_back(kHex[b & 0x0f]);
    }
    return out;
}

std::string ServerLauncher::find_momonga_binary() {
    if (const char* env_bin = std::getenv("MOMONGA_BIN"); env_bin && *env_bin != '\0') {
        if (is_exec_file(fs::path(env_bin))) return std::string(env_bin);
    }
    const fs::path self = executable_path();
    const fs::path self_dir = self.parent_path();
#if defined(_WIN32)
    const std::vector<fs::path> cands = {
        self_dir / "momonga.exe",
        self_dir.parent_path() / "momonga.exe",
    };
#elif defined(__APPLE__)
    const std::vector<fs::path> cands = {
        self_dir / "momonga",
        self_dir.parent_path() / "Resources" / "momonga",
        self_dir.parent_path() / "bin" / "momonga",
        self_dir.parent_path().parent_path().parent_path() / "momonga",
    };
#else
    const std::vector<fs::path> cands = {
        self_dir / "momonga",
        self_dir.parent_path() / "Resources" / "momonga",
        self_dir.parent_path() / "bin" / "momonga",
    };
#endif
    for (const auto& c : cands) {
        if (is_exec_file(c)) return c.string();
    }
#if !defined(_WIN32)
    if (const char* path_env = std::getenv("PATH"); path_env && *path_env != '\0') {
        std::istringstream iss(path_env);
        std::string dir;
        while (std::getline(iss, dir, ':')) {
            if (dir.empty()) continue;
            fs::path c = fs::path(dir) / "momonga";
            if (is_exec_file(c)) return c.string();
        }
    }
#endif
    return {};
}

uint16_t ServerLauncher::allocate_free_loopback_port() {
#if defined(_WIN32)
    WSADATA wsa{};
    WSAStartup(MAKEWORD(2, 2), &wsa);
    SOCKET fd = ::socket(AF_INET, SOCK_STREAM, 0);
    if (fd == INVALID_SOCKET) return 0;
#else
    int fd = ::socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return 0;
#endif
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = 0;
    ::inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);
    uint16_t port = 0;
    if (::bind(fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0) {
        socklen_t len = sizeof(addr);
        if (::getsockname(fd, reinterpret_cast<sockaddr*>(&addr), &len) == 0) {
            port = ntohs(addr.sin_port);
        }
    }
#if defined(_WIN32)
    ::closesocket(fd);
#else
    ::close(fd);
#endif
    return port;
}

bool ServerLauncher::http_request_local(uint16_t port,
                                        const std::string& method,
                                        const std::string& path,
                                        const std::string& bearer_token,
                                        const std::string& body,
                                        int& status_out,
                                        std::string& body_out,
                                        int timeout_ms) {
    status_out = 0;
    body_out.clear();
#if defined(_WIN32)
    WSADATA wsa{};
    WSAStartup(MAKEWORD(2, 2), &wsa);
    SOCKET fd = ::socket(AF_INET, SOCK_STREAM, 0);
    if (fd == INVALID_SOCKET) return false;
    DWORD tv = static_cast<DWORD>(timeout_ms);
    ::setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&tv), sizeof(tv));
    ::setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, reinterpret_cast<const char*>(&tv), sizeof(tv));
#else
    int fd = ::socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return false;
    struct timeval tv{};
    tv.tv_sec = timeout_ms / 1000;
    tv.tv_usec = (timeout_ms % 1000) * 1000;
    ::setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    ::setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
#endif
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(port);
    ::inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);
    if (::connect(fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0) {
#if defined(_WIN32)
        ::closesocket(fd);
#else
        ::close(fd);
#endif
        return false;
    }
    std::ostringstream req;
    req << method << " " << path << " HTTP/1.1\r\n"
        << "Host: 127.0.0.1:" << port << "\r\n";
    if (!bearer_token.empty()) {
        req << "Authorization: Bearer " << bearer_token << "\r\n";
    }
    if (!body.empty()) {
        req << "Content-Type: application/json\r\n"
            << "Content-Length: " << body.size() << "\r\n";
    }
    req << "Connection: close\r\n\r\n" << body;
    const std::string raw_req = req.str();
    ::send(fd, raw_req.data(), static_cast<int>(raw_req.size()), 0);
    std::string raw;
    char buf[4096];
    while (true) {
        int n = static_cast<int>(::recv(fd, buf, sizeof(buf), 0));
        if (n <= 0) break;
        raw.append(buf, static_cast<size_t>(n));
    }
#if defined(_WIN32)
    ::closesocket(fd);
#else
    ::close(fd);
#endif
    if (raw.empty()) return false;
    status_out = parse_http_status(raw);
    body_out = parse_http_body(raw);
    return status_out > 0;
}

std::string ServerLauncher::base_url() const {
    if (port_ == 0) return {};
    return "http://127.0.0.1:" + std::to_string(port_);
}

std::string ServerLauncher::tokenized_url() const {
    if (port_ == 0) return {};
    return "http://127.0.0.1:" + std::to_string(port_) + "/#token=" + token_;
}

bool ServerLauncher::is_running() const {
#if defined(_WIN32)
    if (!proc_handle_) return false;
    DWORD code = 0;
    return GetExitCodeProcess(static_cast<HANDLE>(proc_handle_), &code) && code == STILL_ACTIVE;
#else
    if (pid_ <= 0) return false;
    int status = 0;
    pid_t r = ::waitpid(static_cast<pid_t>(pid_), &status, WNOHANG);
    return r == 0;
#endif
}

DesktopStatus ServerLauncher::query_desktop_status(int timeout_ms) const {
    DesktopStatus out{};
    if (port_ == 0 || token_.empty()) return out;
    int status = 0;
    std::string body;
    if (!http_request_local(port_, "GET", "/api/desktop/status", token_, {}, status, body, timeout_ms) || status != 200) {
        return out;
    }
    out.ok = true;
    out.paused_all = json_bool_field(body, "pausedAll", false);
    out.active_bots = json_int_field(body, "activeBots", 0);
    out.running_bot_runs = json_int_field(body, "runningBotRuns", 0);
    out.pending_approvals = json_int_field(body, "pendingApprovals", 0);
    out.unread_inbox = json_int_field(body, "unreadInbox", 0);
    return out;
}

bool ServerLauncher::post_pause_all() const {
    if (port_ == 0 || token_.empty()) return false;
    int status = 0;
    std::string body;
    return http_request_local(port_, "POST", "/api/bots/pause-all", token_, "{\"reason\":\"Paused from system tray\"}", status, body, 3000) && status == 200;
}

bool ServerLauncher::start(std::string& err_out, int timeout_ms) {
    stop();
    binary_path_ = find_momonga_binary();
    if (binary_path_.empty()) {
        err_out = "Could not locate bundled momonga backend binary.";
        return false;
    }
    port_ = allocate_free_loopback_port();
    if (port_ == 0) {
        err_out = "Failed to allocate a free loopback TCP port.";
        return false;
    }
    token_ = generate_token_hex(32);
    const std::string port_str = std::to_string(port_);

#if defined(_WIN32)
    SetEnvironmentVariableA("MOMONGA_WEBUI_TOKEN", token_.c_str());
    HANDLE job = CreateJobObjectW(nullptr, nullptr);
    if (job) {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{};
        jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(job, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli));
    }
    std::string cmd = "\"" + binary_path_ + "\" --webui --desktop --no-browser --webui-port " + port_str;
    std::vector<char> cmd_buf(cmd.begin(), cmd.end());
    cmd_buf.push_back('\0');
    STARTUPINFOA si{};
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    PROCESS_INFORMATION pi{};
    if (!CreateProcessA(nullptr, cmd_buf.data(), nullptr, nullptr, FALSE,
                        CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi)) {
        if (job) CloseHandle(job);
        err_out = "CreateProcess failed for momonga backend.";
        return false;
    }
    if (job) AssignProcessToJobObject(job, pi.hProcess);
    CloseHandle(pi.hThread);
    proc_handle_ = pi.hProcess;
    job_handle_ = job;
#else
    pid_t child = ::fork();
    if (child < 0) {
        err_out = "fork() failed while starting momonga backend.";
        return false;
    }
    if (child == 0) {
#if defined(__linux__)
        ::prctl(PR_SET_PDEATHSIG, SIGTERM);
#endif
        ::setenv("MOMONGA_WEBUI_TOKEN", token_.c_str(), 1);
        int dn = ::open("/dev/null", O_RDONLY);
        if (dn >= 0) {
            ::dup2(dn, STDIN_FILENO);
            ::close(dn);
        }
        ::execl(binary_path_.c_str(), binary_path_.c_str(),
                "--webui", "--desktop", "--no-browser",
                "--webui-port", port_str.c_str(),
                static_cast<char*>(nullptr));
        ::_exit(127);
    }
    pid_ = static_cast<int>(child);
#endif

    const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeout_ms);
    while (std::chrono::steady_clock::now() < deadline) {
        if (!is_running()) {
            err_out = "momonga backend exited before becoming ready.";
            stop();
            return false;
        }
        int status = 0;
        std::string body;
        if (http_request_local(port_, "GET", "/api/desktop/health", {}, {}, status, body, 1000) && status == 200) {
            return true;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
    err_out = "Timed out waiting for momonga desktop backend health endpoint.";
    stop();
    return false;
}

void ServerLauncher::stop() {
    if (port_ != 0 && !token_.empty() && is_running()) {
        int status = 0;
        std::string body;
        http_request_local(port_, "POST", "/api/desktop/shutdown", token_, "{}", status, body, 1500);
    }
#if defined(_WIN32)
    if (proc_handle_) {
        HANDLE h = static_cast<HANDLE>(proc_handle_);
        if (WaitForSingleObject(h, 2500) == WAIT_TIMEOUT) {
            TerminateProcess(h, 0);
            WaitForSingleObject(h, 1500);
        }
        CloseHandle(h);
        proc_handle_ = nullptr;
    }
    if (job_handle_) {
        CloseHandle(static_cast<HANDLE>(job_handle_));
        job_handle_ = nullptr;
    }
#else
    if (pid_ > 0) {
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(2500);
        while (std::chrono::steady_clock::now() < deadline) {
            int st = 0;
            if (::waitpid(static_cast<pid_t>(pid_), &st, WNOHANG) != 0) {
                pid_ = -1;
                break;
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(50));
        }
        if (pid_ > 0) {
            ::kill(static_cast<pid_t>(pid_), SIGTERM);
            const auto kill_deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(2000);
            while (std::chrono::steady_clock::now() < kill_deadline) {
                int st = 0;
                if (::waitpid(static_cast<pid_t>(pid_), &st, WNOHANG) != 0) {
                    pid_ = -1;
                    break;
                }
                std::this_thread::sleep_for(std::chrono::milliseconds(50));
            }
        }
        if (pid_ > 0) {
            ::kill(static_cast<pid_t>(pid_), SIGKILL);
            int st = 0;
            ::waitpid(static_cast<pid_t>(pid_), &st, 0);
            pid_ = -1;
        }
    }
#endif
    port_ = 0;
    token_.clear();
}

int ServerLauncher::run_smoke_test() {
    ServerLauncher launcher;
    std::string err;
    if (!launcher.start(err, 25000)) {
        std::cerr << "SMOKE FAIL: " << err << "\n";
        return 1;
    }
    int status = 0;
    std::string body;
    if (!http_request_local(launcher.port(), "GET", "/api/desktop/health", {}, {}, status, body, 2000) || status != 200) {
        std::cerr << "SMOKE FAIL: /api/desktop/health returned " << status << "\n";
        launcher.stop();
        return 1;
    }
    std::cout << "SMOKE OK: " << launcher.base_url() << " " << body << "\n";
    launcher.stop();
    return 0;
}

} // namespace momonga_desktop
