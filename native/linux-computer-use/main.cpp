#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <map>
#include <mutex>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace {

// ---------------------------------------------------------------------------
// String & Base64 helpers
// ---------------------------------------------------------------------------

std::string toLowerAscii(std::string s) {
  for (char& c : s) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  }
  return s;
}

std::string trimAscii(const std::string& s) {
  size_t start = 0;
  while (start < s.size() && (s[start] == ' ' || s[start] == '\t' || s[start] == '\r' || s[start] == '\n')) ++start;
  size_t end = s.size();
  while (end > start && (s[end - 1] == ' ' || s[end - 1] == '\t' || s[end - 1] == '\r' || s[end - 1] == '\n')) --end;
  return s.substr(start, end - start);
}

std::string base64Encode(const uint8_t* data, size_t len) {
  static constexpr char kTable[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve(((len + 2) / 3) * 4);
  for (size_t i = 0; i < len; i += 3) {
    uint32_t v = static_cast<uint32_t>(data[i]) << 16;
    if (i + 1 < len) v |= static_cast<uint32_t>(data[i + 1]) << 8;
    if (i + 2 < len) v |= static_cast<uint32_t>(data[i + 2]);
    out.push_back(kTable[(v >> 18) & 0x3F]);
    out.push_back(kTable[(v >> 12) & 0x3F]);
    out.push_back(i + 1 < len ? kTable[(v >> 6) & 0x3F] : '=');
    out.push_back(i + 2 < len ? kTable[v & 0x3F] : '=');
  }
  return out;
}

std::string envOf(const char* name) {
  const char* val = std::getenv(name);
  return val ? std::string(val) : std::string();
}

// ---------------------------------------------------------------------------
// Minimal, strict JSON value / parser / serializer
// ---------------------------------------------------------------------------

struct Json {
  enum class Type { Null, Bool, Number, String, Array, Object };
  Type type = Type::Null;
  bool boolVal = false;
  double numVal = 0.0;
  std::string strVal;
  std::vector<Json> arrVal;
  std::map<std::string, Json> objVal;

  static Json makeNull() { return Json(); }
  static Json makeBool(bool b) { Json j; j.type = Type::Bool; j.boolVal = b; return j; }
  static Json makeNumber(double n) { Json j; j.type = Type::Number; j.numVal = n; return j; }
  static Json makeInt(int64_t n) { return makeNumber(static_cast<double>(n)); }
  static Json makeString(std::string s) { Json j; j.type = Type::String; j.strVal = std::move(s); return j; }
  static Json makeArray() { Json j; j.type = Type::Array; return j; }
  static Json makeObject() { Json j; j.type = Type::Object; return j; }

  bool isObject() const { return type == Type::Object; }
  bool isArray() const { return type == Type::Array; }
  bool isString() const { return type == Type::String; }
  bool isNumber() const { return type == Type::Number; }
  bool isBool() const { return type == Type::Bool; }

  const Json* get(const std::string& key) const {
    if (type != Type::Object) return nullptr;
    auto it = objVal.find(key);
    return it == objVal.end() ? nullptr : &it->second;
  }

  std::optional<std::string> getString(const std::string& key) const {
    const Json* v = get(key);
    if (v && v->isString()) return v->strVal;
    return std::nullopt;
  }

  std::optional<double> getNumber(const std::string& key) const {
    const Json* v = get(key);
    if (v && v->isNumber()) return v->numVal;
    return std::nullopt;
  }

  std::optional<int64_t> getInt(const std::string& key) const {
    auto n = getNumber(key);
    if (!n.has_value()) return std::nullopt;
    return static_cast<int64_t>(*n);
  }

  std::optional<bool> getBool(const std::string& key) const {
    const Json* v = get(key);
    if (v && v->isBool()) return v->boolVal;
    return std::nullopt;
  }
};

void escapeJsonString(const std::string& s, std::string& out) {
  out.push_back('"');
  for (unsigned char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back(static_cast<char>(c));
        }
        break;
    }
  }
  out.push_back('"');
}

void serializeJsonInto(const Json& j, std::string& out) {
  switch (j.type) {
    case Json::Type::Null:
      out += "null";
      break;
    case Json::Type::Bool:
      out += j.boolVal ? "true" : "false";
      break;
    case Json::Type::Number: {
      if (!std::isfinite(j.numVal)) {
        out += "0";
      } else if (std::floor(j.numVal) == j.numVal && std::fabs(j.numVal) < 9007199254740992.0) {
        out += std::to_string(static_cast<int64_t>(j.numVal));
      } else {
        char buf[64];
        std::snprintf(buf, sizeof(buf), "%.6g", j.numVal);
        out += buf;
      }
      break;
    }
    case Json::Type::String:
      escapeJsonString(j.strVal, out);
      break;
    case Json::Type::Array: {
      out.push_back('[');
      for (size_t i = 0; i < j.arrVal.size(); ++i) {
        if (i > 0) out.push_back(',');
        serializeJsonInto(j.arrVal[i], out);
      }
      out.push_back(']');
      break;
    }
    case Json::Type::Object: {
      out.push_back('{');
      bool first = true;
      for (const auto& kv : j.objVal) {
        if (!first) out.push_back(',');
        first = false;
        escapeJsonString(kv.first, out);
        out.push_back(':');
        serializeJsonInto(kv.second, out);
      }
      out.push_back('}');
      break;
    }
  }
}

std::string serializeJson(const Json& j) {
  std::string out;
  serializeJsonInto(j, out);
  return out;
}

class JsonParser {
 public:
  explicit JsonParser(const std::string& src) : s_(src) {}

  std::optional<Json> parse() {
    skipWs();
    auto v = parseValue(0);
    if (!v.has_value()) return std::nullopt;
    skipWs();
    return pos_ == s_.size() ? v : std::nullopt;
  }

 private:
  const std::string& s_;
  size_t pos_ = 0;

  void skipWs() {
    while (pos_ < s_.size() && (s_[pos_] == ' ' || s_[pos_] == '\t' || s_[pos_] == '\r' || s_[pos_] == '\n')) ++pos_;
  }

  std::optional<Json> parseValue(int depth) {
    if (depth > 64 || pos_ >= s_.size()) return std::nullopt;
    skipWs();
    if (pos_ >= s_.size()) return std::nullopt;
    char c = s_[pos_];
    if (c == 'n') return parseLiteral("null", Json::makeNull());
    if (c == 't') return parseLiteral("true", Json::makeBool(true));
    if (c == 'f') return parseLiteral("false", Json::makeBool(false));
    if (c == '"') {
      auto str = parseString();
      if (!str.has_value()) return std::nullopt;
      return Json::makeString(std::move(*str));
    }
    if (c == '[') return parseArray(depth + 1);
    if (c == '{') return parseObject(depth + 1);
    if (c == '-' || (c >= '0' && c <= '9')) return parseNumber();
    return std::nullopt;
  }

  std::optional<Json> parseLiteral(const char* lit, Json val) {
    size_t len = std::strlen(lit);
    if (pos_ + len <= s_.size() && s_.compare(pos_, len, lit) == 0) {
      pos_ += len;
      return val;
    }
    return std::nullopt;
  }

  static void appendUtf8(std::string& out, uint32_t cp) {
    if (cp <= 0x7F) {
      out.push_back(static_cast<char>(cp));
    } else if (cp <= 0x7FF) {
      out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
      out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else if (cp <= 0xFFFF) {
      out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
      out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
      out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else if (cp <= 0x10FFFF) {
      out.push_back(static_cast<char>(0xF0 | (cp >> 18)));
      out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
      out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
      out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    }
  }

  std::optional<uint16_t> parseHex4() {
    if (pos_ + 4 > s_.size()) return std::nullopt;
    uint16_t val = 0;
    for (int i = 0; i < 4; ++i) {
      char c = s_[pos_++];
      val <<= 4;
      if (c >= '0' && c <= '9') val |= static_cast<uint16_t>(c - '0');
      else if (c >= 'a' && c <= 'f') val |= static_cast<uint16_t>(c - 'a' + 10);
      else if (c >= 'A' && c <= 'F') val |= static_cast<uint16_t>(c - 'A' + 10);
      else return std::nullopt;
    }
    return val;
  }

  std::optional<std::string> parseString() {
    if (pos_ >= s_.size() || s_[pos_] != '"') return std::nullopt;
    ++pos_;
    std::string out;
    while (pos_ < s_.size()) {
      char c = s_[pos_++];
      if (c == '"') return out;
      if (c == '\\') {
        if (pos_ >= s_.size()) return std::nullopt;
        char e = s_[pos_++];
        switch (e) {
          case '"': out.push_back('"'); break;
          case '\\': out.push_back('\\'); break;
          case '/': out.push_back('/'); break;
          case 'b': out.push_back('\b'); break;
          case 'f': out.push_back('\f'); break;
          case 'n': out.push_back('\n'); break;
          case 'r': out.push_back('\r'); break;
          case 't': out.push_back('\t'); break;
          case 'u': {
            auto u1 = parseHex4();
            if (!u1.has_value()) return std::nullopt;
            uint32_t cp = *u1;
            if (cp >= 0xD800 && cp <= 0xDBFF && pos_ + 2 <= s_.size() && s_[pos_] == '\\' && s_[pos_ + 1] == 'u') {
              pos_ += 2;
              auto u2 = parseHex4();
              if (!u2.has_value() || *u2 < 0xDC00 || *u2 > 0xDFFF) return std::nullopt;
              cp = 0x10000 + (((cp - 0xD800) << 10) | (*u2 - 0xDC00));
            }
            appendUtf8(out, cp);
            break;
          }
          default: return std::nullopt;
        }
      } else {
        out.push_back(c);
      }
    }
    return std::nullopt;
  }

  std::optional<Json> parseNumber() {
    size_t start = pos_;
    if (s_[pos_] == '-') ++pos_;
    if (pos_ >= s_.size() || s_[pos_] < '0' || s_[pos_] > '9') return std::nullopt;
    while (pos_ < s_.size() && s_[pos_] >= '0' && s_[pos_] <= '9') ++pos_;
    if (pos_ < s_.size() && s_[pos_] == '.') {
      ++pos_;
      if (pos_ >= s_.size() || s_[pos_] < '0' || s_[pos_] > '9') return std::nullopt;
      while (pos_ < s_.size() && s_[pos_] >= '0' && s_[pos_] <= '9') ++pos_;
    }
    if (pos_ < s_.size() && (s_[pos_] == 'e' || s_[pos_] == 'E')) {
      ++pos_;
      if (pos_ < s_.size() && (s_[pos_] == '+' || s_[pos_] == '-')) ++pos_;
      if (pos_ >= s_.size() || s_[pos_] < '0' || s_[pos_] > '9') return std::nullopt;
      while (pos_ < s_.size() && s_[pos_] >= '0' && s_[pos_] <= '9') ++pos_;
    }
    char* endPtr = nullptr;
    double val = std::strtod(s_.c_str() + start, &endPtr);
    if (endPtr != s_.c_str() + pos_) return std::nullopt;
    return Json::makeNumber(val);
  }

  std::optional<Json> parseArray(int depth) {
    ++pos_;
    Json arr = Json::makeArray();
    skipWs();
    if (pos_ < s_.size() && s_[pos_] == ']') {
      ++pos_;
      return arr;
    }
    while (pos_ < s_.size()) {
      auto v = parseValue(depth);
      if (!v.has_value()) return std::nullopt;
      arr.arrVal.push_back(std::move(*v));
      skipWs();
      if (pos_ < s_.size() && s_[pos_] == ',') {
        ++pos_;
        continue;
      }
      if (pos_ < s_.size() && s_[pos_] == ']') {
        ++pos_;
        return arr;
      }
      return std::nullopt;
    }
    return std::nullopt;
  }

  std::optional<Json> parseObject(int depth) {
    ++pos_;
    Json obj = Json::makeObject();
    skipWs();
    if (pos_ < s_.size() && s_[pos_] == '}') {
      ++pos_;
      return obj;
    }
    while (pos_ < s_.size()) {
      skipWs();
      auto key = parseString();
      if (!key.has_value()) return std::nullopt;
      skipWs();
      if (pos_ >= s_.size() || s_[pos_] != ':') return std::nullopt;
      ++pos_;
      auto val = parseValue(depth);
      if (!val.has_value()) return std::nullopt;
      obj.objVal[std::move(*key)] = std::move(*val);
      skipWs();
      if (pos_ < s_.size() && s_[pos_] == ',') {
        ++pos_;
        continue;
      }
      if (pos_ < s_.size() && s_[pos_] == '}') {
        ++pos_;
        return obj;
      }
      return std::nullopt;
    }
    return std::nullopt;
  }
};

struct HelperError : std::runtime_error {
  using std::runtime_error::runtime_error;
};

// ---------------------------------------------------------------------------
// Stdout JSON-RPC writer (thread-safe)
// ---------------------------------------------------------------------------

std::mutex gStdoutMutex;

void writeJsonLine(const Json& obj) {
  std::string line = serializeJson(obj);
  line.push_back('\n');
  std::lock_guard<std::mutex> lock(gStdoutMutex);
  std::fwrite(line.data(), 1, line.size(), stdout);
  std::fflush(stdout);
}

void sendResult(const Json& id, const Json& result) {
  Json msg = Json::makeObject();
  msg.objVal["jsonrpc"] = Json::makeString("2.0");
  msg.objVal["id"] = id;
  msg.objVal["result"] = result;
  writeJsonLine(msg);
}

void sendError(const Json& id, const std::string& message) {
  Json err = Json::makeObject();
  err.objVal["code"] = Json::makeInt(-32000);
  err.objVal["message"] = Json::makeString(message);
  Json msg = Json::makeObject();
  msg.objVal["jsonrpc"] = Json::makeString("2.0");
  msg.objVal["id"] = id;
  msg.objVal["error"] = std::move(err);
  writeJsonLine(msg);
}

void sendNotification(const std::string& method, const Json& params) {
  Json msg = Json::makeObject();
  msg.objVal["jsonrpc"] = Json::makeString("2.0");
  msg.objVal["method"] = Json::makeString(method);
  msg.objVal["params"] = params;
  writeJsonLine(msg);
}

// ---------------------------------------------------------------------------
// Subprocess runner & PATH lookup
// ---------------------------------------------------------------------------

bool hasProgram(const std::string& name) {
  if (name.find('/') != std::string::npos) return access(name.c_str(), X_OK) == 0;
  std::string pathEnv = envOf("PATH");
  if (pathEnv.empty()) pathEnv = "/usr/local/bin:/usr/bin:/bin";
  std::stringstream ss(pathEnv);
  std::string dir;
  while (std::getline(ss, dir, ':')) {
    if (dir.empty()) dir = ".";
    std::string full = dir + "/" + name;
    if (access(full.c_str(), X_OK) == 0) return true;
  }
  return false;
}

struct CmdResult {
  int exitCode = -1;
  std::string stdoutData;
  std::string stderrData;
};

CmdResult runCommand(const std::vector<std::string>& argv, const std::string& stdinData = "", int timeoutMs = 15000) {
  int inPipe[2] = {-1, -1};
  int outPipe[2] = {-1, -1};
  int errPipe[2] = {-1, -1};
  if (pipe(inPipe) != 0 || pipe(outPipe) != 0 || pipe(errPipe) != 0) {
    if (inPipe[0] >= 0) { close(inPipe[0]); close(inPipe[1]); }
    if (outPipe[0] >= 0) { close(outPipe[0]); close(outPipe[1]); }
    if (errPipe[0] >= 0) { close(errPipe[0]); close(errPipe[1]); }
    return {-1, "", "pipe() failed"};
  }

  pid_t pid = fork();
  if (pid < 0) {
    close(inPipe[0]); close(inPipe[1]);
    close(outPipe[0]); close(outPipe[1]);
    close(errPipe[0]); close(errPipe[1]);
    return {-1, "", "fork() failed"};
  }

  if (pid == 0) {
    dup2(inPipe[0], STDIN_FILENO);
    dup2(outPipe[1], STDOUT_FILENO);
    dup2(errPipe[1], STDERR_FILENO);
    close(inPipe[0]); close(inPipe[1]);
    close(outPipe[0]); close(outPipe[1]);
    close(errPipe[0]); close(errPipe[1]);

    std::vector<char*> cargs;
    cargs.reserve(argv.size() + 1);
    for (const auto& a : argv) cargs.push_back(const_cast<char*>(a.c_str()));
    cargs.push_back(nullptr);
    execvp(cargs[0], cargs.data());
    _exit(127);
  }

  close(inPipe[0]);
  close(outPipe[1]);
  close(errPipe[1]);

  if (!stdinData.empty()) {
    size_t written = 0;
    while (written < stdinData.size()) {
      ssize_t n = write(inPipe[1], stdinData.data() + written, stdinData.size() - written);
      if (n <= 0) break;
      written += static_cast<size_t>(n);
    }
  }
  close(inPipe[1]);

  fcntl(outPipe[0], F_SETFL, O_NONBLOCK);
  fcntl(errPipe[0], F_SETFL, O_NONBLOCK);

  CmdResult res;
  bool outOpen = true;
  bool errOpen = true;
  int elapsed = 0;
  constexpr int kPollStepMs = 50;
  char buf[8192];

  while ((outOpen || errOpen) && elapsed < timeoutMs) {
    struct pollfd pfds[2];
    int nfds = 0;
    if (outOpen) { pfds[nfds].fd = outPipe[0]; pfds[nfds].events = POLLIN; ++nfds; }
    if (errOpen) { pfds[nfds].fd = errPipe[0]; pfds[nfds].events = POLLIN; ++nfds; }
    int rc = poll(pfds, static_cast<nfds_t>(nfds), kPollStepMs);
    if (rc == 0) {
      elapsed += kPollStepMs;
      continue;
    }
    if (rc < 0) break;
    for (int i = 0; i < nfds; ++i) {
      if (pfds[i].revents & (POLLIN | POLLHUP | POLLERR)) {
        ssize_t n = read(pfds[i].fd, buf, sizeof(buf));
        if (n > 0) {
          if (pfds[i].fd == outPipe[0]) res.stdoutData.append(buf, static_cast<size_t>(n));
          else res.stderrData.append(buf, static_cast<size_t>(n));
        } else if (n == 0) {
          if (pfds[i].fd == outPipe[0]) outOpen = false;
          else errOpen = false;
        }
      }
    }
  }

  if (outOpen || errOpen) {
    kill(pid, SIGKILL);
  }
  close(outPipe[0]);
  close(errPipe[0]);

  int status = 0;
  waitpid(pid, &status, 0);
  res.exitCode = WIFEXITED(status) ? WEXITSTATUS(status) : -1;
  return res;
}

// ---------------------------------------------------------------------------
// Session detection (Wayland / X11 / Headless)
// ---------------------------------------------------------------------------

enum class DisplayServer { Headless, Wayland, X11 };

struct LinuxCapabilities {
  DisplayServer server = DisplayServer::Headless;
  bool hasPython3 = false;
  bool hasAtSpi = false;
  bool hasXdotool = false;
  bool hasWmctrl = false;
  bool hasImport = false;
  bool hasScrot = false;
  bool hasMaim = false;
  bool hasGrim = false;
  bool hasGnomeScreenshot = false;
  bool hasGdbus = false;
  bool hasYdotool = false;
  bool hasWtype = false;
  bool hasHyprctl = false;
  bool hasSwaymsg = false;
  bool hasGtk = false;
  bool hasTk = false;

  std::string serverName() const {
    if (server == DisplayServer::Wayland) return "wayland";
    if (server == DisplayServer::X11) return "x11";
    return "headless";
  }

  bool canCapture() const {
    if (server == DisplayServer::Headless) return false;
    if (server == DisplayServer::Wayland) return hasGrim || hasGnomeScreenshot;
    return hasImport || hasMaim || hasScrot || hasGnomeScreenshot;
  }

  bool canInjectPointer() const {
    if (server == DisplayServer::Headless) return false;
    if (server == DisplayServer::Wayland) return hasYdotool || (hasXdotool && !envOf("DISPLAY").empty());
    return hasXdotool;
  }

  bool canInjectKeyboard() const {
    if (server == DisplayServer::Headless) return false;
    if (server == DisplayServer::Wayland) return hasWtype || hasYdotool || (hasXdotool && !envOf("DISPLAY").empty());
    return hasXdotool;
  }

  bool canInjectInput() const {
    return canInjectPointer() && canInjectKeyboard();
  }
};

LinuxCapabilities detectCapabilities() {
  LinuxCapabilities cap;
  std::string wayland = envOf("WAYLAND_DISPLAY");
  std::string x11 = envOf("DISPLAY");
  std::string sessionType = toLowerAscii(envOf("XDG_SESSION_TYPE"));

  if (!wayland.empty() || sessionType == "wayland") cap.server = DisplayServer::Wayland;
  else if (!x11.empty() || sessionType == "x11") cap.server = DisplayServer::X11;
  else cap.server = DisplayServer::Headless;

  cap.hasPython3 = hasProgram("python3");
  cap.hasXdotool = hasProgram("xdotool");
  cap.hasWmctrl = hasProgram("wmctrl");
  cap.hasImport = hasProgram("import");
  cap.hasScrot = hasProgram("scrot");
  cap.hasMaim = hasProgram("maim");
  cap.hasGrim = hasProgram("grim");
  cap.hasGnomeScreenshot = hasProgram("gnome-screenshot");
  cap.hasGdbus = hasProgram("gdbus");
  cap.hasYdotool = hasProgram("ydotool");
  cap.hasWtype = hasProgram("wtype");
  cap.hasHyprctl = hasProgram("hyprctl");
  cap.hasSwaymsg = hasProgram("swaymsg");

  if (cap.hasPython3 && cap.server != DisplayServer::Headless) {
    auto probe = runCommand(
        {"python3", "-c",
         "import json\n"
         "out = {'atspi': False, 'gtk': False, 'tk': False}\n"
         "try:\n"
         "  import gi; gi.require_version('Atspi', '2.0'); from gi.repository import Atspi\n"
         "  out['atspi'] = True\n"
         "except Exception: pass\n"
         "try:\n"
         "  import gi; gi.require_version('Gtk', '3.0'); from gi.repository import Gtk\n"
         "  out['gtk'] = True\n"
         "except Exception: pass\n"
         "try:\n"
         "  import tkinter\n"
         "  out['tk'] = True\n"
         "except Exception: pass\n"
         "print(json.dumps(out))\n"},
        "", 5000);
    if (probe.exitCode == 0) {
      JsonParser p(trimAscii(probe.stdoutData));
      if (auto parsed = p.parse(); parsed && parsed->isObject()) {
        cap.hasAtSpi = parsed->getBool("atspi").value_or(false);
        cap.hasGtk = parsed->getBool("gtk").value_or(false);
        cap.hasTk = parsed->getBool("tk").value_or(false);
      }
    }
  }
  return cap;
}

// ---------------------------------------------------------------------------
// Common AT-SPI2 helper script (works on both X11 and Wayland)
// ---------------------------------------------------------------------------

static const char* kAtSpiScript = R"PY(
import json, sys
import gi
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi

MAX_NODES = 250

def get_bounds(obj):
    try:
        comp = obj.get_component_iface()
        if comp:
            ext = comp.get_extents(Atspi.CoordType.SCREEN)
            return {'x': float(ext.x), 'y': float(ext.y), 'width': float(ext.width), 'height': float(ext.height)}
    except Exception:
        pass
    return None

def list_atspi_windows():
    desktop = Atspi.get_desktop(0)
    out = []
    if not desktop:
        return out
    wid = 1
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if not app:
            continue
        app_name = app.get_name() or 'Unknown'
        pid = 0
        try:
            pid = int(app.get_process_id())
        except Exception:
            pass
        for j in range(app.get_child_count()):
            win = app.get_child_at_index(j)
            if not win:
                continue
            title = win.get_name() or ''
            b = get_bounds(win) or {'x': 0.0, 'y': 0.0, 'width': 0.0, 'height': 0.0}
            if b['width'] < 2 or b['height'] < 2:
                continue
            st = win.get_state_set()
            minimized = bool(st.contains(Atspi.StateType.ICONIFIED)) if st else False
            showing = bool(st.contains(Atspi.StateType.SHOWING)) if st else True
            out.append({
                'windowId': (pid << 16) + (j + 1) if pid > 0 else wid,
                'appName': app_name,
                'pid': pid,
                'title': title,
                'bounds': b,
                'minimized': minimized,
                'onScreen': showing and not minimized,
            })
            wid += 1
    return out

def find_window_node(pid, app_name, title):
    desktop = Atspi.get_desktop(0)
    if not desktop:
        return None
    target_app = (app_name or '').lower()
    target_title = title or ''
    fallback = None
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if not app:
            continue
        a_pid = 0
        try:
            a_pid = int(app.get_process_id())
        except Exception:
            pass
        a_name = (app.get_name() or '').lower()
        if pid and a_pid != pid and (not target_app or target_app not in a_name):
            continue
        if not pid and target_app and target_app not in a_name:
            continue
        for j in range(app.get_child_count()):
            win = app.get_child_at_index(j)
            if not win:
                continue
            if fallback is None:
                fallback = win
            if target_title and (win.get_name() or '') == target_title:
                return win
    return fallback

def build_tree(elem, prefix, depth, max_depth, state):
    if depth >= max_depth or state['visited'] >= MAX_NODES:
        return []
    nodes = []
    count = 0
    try:
        count = elem.get_child_count()
    except Exception:
        return []
    for idx in range(count):
        if state['visited'] >= MAX_NODES:
            break
        child = elem.get_child_at_index(idx)
        if not child:
            continue
        state['visited'] += 1
        p = str(idx) if not prefix else f"{prefix}/{idx}"
        role = 'Control'
        try:
            role = child.get_role_name() or 'Control'
        except Exception:
            pass
        title = child.get_name() or None
        desc = None
        try:
            desc = child.get_description() or None
        except Exception:
            pass
        val = None
        try:
            txt = child.get_text_iface()
            if txt:
                raw = txt.get_text(0, 200)
                if raw:
                    val = raw[:200]
        except Exception:
            pass
        st = child.get_state_set()
        enabled = bool(st.contains(Atspi.StateType.ENABLED)) if st else True
        focused = bool(st.contains(Atspi.StateType.FOCUSED)) if st else False
        actions = []
        try:
            act = child.get_action_iface()
            if act:
                for ai in range(act.get_n_actions()):
                    aname = act.get_action_name(ai)
                    if aname:
                        actions.append(aname)
        except Exception:
            pass
        node = {
            'path': p,
            'role': role,
            'enabled': enabled,
            'focused': focused,
            'actions': actions,
        }
        if title:
            node['title'] = title
        if desc:
            node['label'] = desc
        if val is not None:
            node['value'] = val
        frame = get_bounds(child)
        if frame and frame['width'] > 0 and frame['height'] > 0:
            node['frame'] = frame
        nested = build_tree(child, p, depth + 1, max_depth, state)
        if nested:
            node['children'] = nested
        nodes.append(node)
    return nodes

def resolve_path(root, path_str):
    segs = [int(s) for s in path_str.split('/') if s != '']
    cur = root
    for seg in segs:
        if seg < 0 or seg >= cur.get_child_count():
            raise RuntimeError(f"Accessibility element {path_str} no longer exists in the window.")
        cur = cur.get_child_at_index(seg)
        if not cur:
            raise RuntimeError(f"Accessibility element {path_str} no longer exists in the window.")
    return cur

def handle_req(req):
    op = req.get('op')
    if op == 'list_windows':
        return {'ok': True, 'windows': list_atspi_windows()}
    win = find_window_node(req.get('pid', 0), req.get('appName', ''), req.get('title', ''))
    if not win:
        return {'ok': False, 'error': 'Window exposed no AT-SPI2 accessibility node.'}
    if op == 'inspect':
        max_depth = max(1, min(int(req.get('maxDepth', 4)), 8))
        tree = build_tree(win, '', 0, max_depth, {'visited': 0})
        return {'ok': True, 'axTree': tree}
    if op == 'ax_press':
        el = resolve_path(win, req['elementPath'])
        act = el.get_action_iface()
        if not act or act.get_n_actions() == 0:
            return {'ok': False, 'error': f"Element {req['elementPath']} exposes no AT-SPI2 action."}
        ok = act.do_action(0)
        return {'ok': bool(ok), 'frame': get_bounds(el), 'error': None if ok else 'AT-SPI2 do_action failed.'}
    if op == 'ax_set_value':
        el = resolve_path(win, req['elementPath'])
        ed = el.get_editable_text_iface()
        if not ed:
            return {'ok': False, 'error': f"Element {req['elementPath']} is not editable via AT-SPI2."}
        ed.set_text_contents(req['value'])
        return {'ok': True, 'frame': get_bounds(el)}
    if op == 'ax_menu':
        menu_path = req.get('menuPath', [])
        if not menu_path:
            return {'ok': False, 'error': 'ax_menu requires non-empty menuPath.'}
        def find_named(node, target_lower, depth=0):
            if depth > 6:
                return None
            for idx in range(node.get_child_count()):
                ch = node.get_child_at_index(idx)
                if not ch:
                    continue
                if (ch.get_name() or '').lower() == target_lower:
                    return ch
                found = find_named(ch, target_lower, depth + 1)
                if found:
                    return found
            return None
        cur = win
        for item_name in menu_path:
            matched = find_named(cur, item_name.lower())
            if not matched:
                return {'ok': False, 'error': f'Menu item "{item_name}" was not found.'}
            act = matched.get_action_iface()
            if act and act.get_n_actions() > 0:
                act.do_action(0)
            cur = matched
        return {'ok': True}
    return {'ok': False, 'error': f'Unknown AT-SPI2 op: {op}'}

def serve():
    for raw_line in sys.stdin:
        raw_line = raw_line.strip()
        if not raw_line:
            continue
        try:
            req = json.loads(raw_line)
            if req.get('op') == 'shutdown':
                return
            resp = handle_req(req)
        except Exception as e:
            resp = {'ok': False, 'error': str(e)}
        sys.stdout.write(json.dumps(resp) + '\n')
        sys.stdout.flush()

if __name__ == '__main__':
    serve()
)PY";

// ---------------------------------------------------------------------------
// Live Viewer Controller (spawns lightweight GTK3/Tkinter viewer subprocess)
// ---------------------------------------------------------------------------

static const char* kViewerScript = R"PY(
import json, sys, threading

def send(method, params=None):
    sys.stdout.write(json.dumps({'method': method, 'params': params or {}}) + '\n')
    sys.stdout.flush()

def run_tk():
    import tkinter as tk
    root = tk.Tk()
    root.title('Momonga Computer Use — Live Viewer')
    root.geometry('760x520')
    root.configure(bg='#14161a')
    state = {'sessionKey': '', 'header': 'No active Computer Use session', 'preview': ''}

    top = tk.Frame(root, bg='#14161a')
    top.pack(fill='x', padx=8, pady=6)
    tk.Button(top, text='Take control', command=lambda: send('viewer.takeover', {'sessionKey': state['sessionKey']} if state['sessionKey'] else {})).pack(side='left', padx=4)
    tk.Button(top, text='Resume', command=lambda: send('viewer.resume', {'sessionKey': state['sessionKey']} if state['sessionKey'] else {})).pack(side='left', padx=4)
    tk.Button(top, text='Stop all (Esc)', command=lambda: send('viewer.stopAll', {})).pack(side='left', padx=4)

    header = tk.Label(root, text=state['header'], fg='#e6ebf2', bg='#14161a', anchor='w')
    header.pack(fill='x', padx=12, pady=4)
    preview = tk.Label(root, text='', fg='#ffffff', bg='#1e3a8a')
    preview.pack(fill='x', side='bottom', padx=12, pady=8)

    root.bind('<Escape>', lambda _e: send('viewer.stopAll', {}))
    root.protocol('WM_DELETE_WINDOW', lambda: (send('viewer.closed', {}), root.withdraw()))

    def reader():
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except Exception:
                continue
            cmd = msg.get('cmd')
            if cmd == 'shutdown':
                root.after(0, root.destroy)
                return
            elif cmd == 'open':
                root.after(0, root.deiconify)
            elif cmd == 'close':
                root.after(0, root.withdraw)
            elif cmd == 'session':
                state['sessionKey'] = msg.get('sessionKey', '')
                txt = f"{msg.get('appName', '')} — {msg.get('windowTitle', '')} [{msg.get('state', 'active')}]"
                root.after(0, lambda t=txt: header.config(text=t))
            elif cmd == 'preview':
                txt = msg.get('summary', '')
                bg = '#7f1d1d' if msg.get('highRisk') else '#1e3a8a'
                root.after(0, lambda t=txt, c=bg: preview.config(text=t, bg=c))
            elif cmd == 'clearPreview':
                root.after(0, lambda: preview.config(text='', bg='#14161a'))

    threading.Thread(target=reader, daemon=True).start()
    root.mainloop()

if __name__ == '__main__':
    try:
        run_tk()
    except Exception:
        sys.exit(0)
)PY";

class LinuxViewerController {
 public:
  explicit LinuxViewerController(const LinuxCapabilities& cap) : cap_(cap) {}
  ~LinuxViewerController() { shutdown(); }

  void openWindow() {
    ensureStarted();
    Json m = Json::makeObject();
    m.objVal["cmd"] = Json::makeString("open");
    sendToViewer(m);
  }

  void closeWindow() {
    Json m = Json::makeObject();
    m.objVal["cmd"] = Json::makeString("close");
    sendToViewer(m);
  }

  void updateSession(const std::string& sessionKey, const std::string& appName, const std::string& title, const std::string& state) {
    if (pid_ <= 0) return;
    Json m = Json::makeObject();
    m.objVal["cmd"] = Json::makeString("session");
    m.objVal["sessionKey"] = Json::makeString(sessionKey);
    m.objVal["appName"] = Json::makeString(appName);
    m.objVal["windowTitle"] = Json::makeString(title);
    m.objVal["state"] = Json::makeString(state);
    sendToViewer(m);
  }

  void setPreview(const std::string& sessionKey, const std::string& summary, bool highRisk) {
    if (pid_ <= 0) return;
    Json m = Json::makeObject();
    m.objVal["cmd"] = Json::makeString("preview");
    m.objVal["sessionKey"] = Json::makeString(sessionKey);
    m.objVal["summary"] = Json::makeString(summary);
    m.objVal["highRisk"] = Json::makeBool(highRisk);
    sendToViewer(m);
  }

  void clearPreview() {
    if (pid_ <= 0) return;
    Json m = Json::makeObject();
    m.objVal["cmd"] = Json::makeString("clearPreview");
    sendToViewer(m);
  }

  void shutdown() {
    std::lock_guard<std::mutex> lock(mu_);
    if (pid_ <= 0) return;
    if (inFd_ >= 0) {
      const char* bye = "{\"cmd\":\"shutdown\"}\n";
      (void)write(inFd_, bye, std::strlen(bye));
      close(inFd_);
      inFd_ = -1;
    }
    kill(pid_, SIGTERM);
    int st = 0;
    waitpid(pid_, &st, 0);
    pid_ = -1;
    if (reader_.joinable()) reader_.join();
  }

 private:
  LinuxCapabilities cap_;
  std::mutex mu_;
  pid_t pid_ = -1;
  int inFd_ = -1;
  std::thread reader_;

  void ensureStarted() {
    std::lock_guard<std::mutex> lock(mu_);
    if (pid_ > 0 || !cap_.hasPython3 || !cap_.hasTk || cap_.server == DisplayServer::Headless) return;
    int inPipe[2] = {-1, -1};
    int outPipe[2] = {-1, -1};
    if (pipe(inPipe) != 0 || pipe(outPipe) != 0) return;
    pid_t child = fork();
    if (child < 0) {
      close(inPipe[0]); close(inPipe[1]);
      close(outPipe[0]); close(outPipe[1]);
      return;
    }
    if (child == 0) {
      dup2(inPipe[0], STDIN_FILENO);
      dup2(outPipe[1], STDOUT_FILENO);
      close(inPipe[0]); close(inPipe[1]);
      close(outPipe[0]); close(outPipe[1]);
      execlp("python3", "python3", "-c", kViewerScript, static_cast<char*>(nullptr));
      _exit(127);
    }
    close(inPipe[0]);
    close(outPipe[1]);
    pid_ = child;
    inFd_ = inPipe[1];
    int readFd = outPipe[0];
    reader_ = std::thread([readFd]() {
      FILE* f = fdopen(readFd, "r");
      if (!f) { close(readFd); return; }
      char buf[4096];
      while (std::fgets(buf, sizeof(buf), f)) {
        std::string line = trimAscii(buf);
        if (line.empty()) continue;
        JsonParser p(line);
        auto parsed = p.parse();
        if (!parsed || !parsed->isObject()) continue;
        auto method = parsed->getString("method");
        if (!method) continue;
        const Json* params = parsed->get("params");
        sendNotification(*method, (params && params->isObject()) ? *params : Json::makeObject());
      }
      std::fclose(f);
    });
  }

  void sendToViewer(const Json& msg) {
    std::lock_guard<std::mutex> lock(mu_);
    if (inFd_ < 0) return;
    std::string line = serializeJson(msg) + "\n";
    (void)write(inFd_, line.data(), line.size());
  }
};

// ---------------------------------------------------------------------------
// Linux Desktop Controller (X11 + Wayland + AT-SPI2)
// ---------------------------------------------------------------------------

struct Bounds {
  double x = 0, y = 0, width = 0, height = 0;
  Json toJson() const {
    Json o = Json::makeObject();
    o.objVal["x"] = Json::makeNumber(x);
    o.objVal["y"] = Json::makeNumber(y);
    o.objVal["width"] = Json::makeNumber(width);
    o.objVal["height"] = Json::makeNumber(height);
    return o;
  }
};

struct WindowInfo {
  int64_t windowId = 0;
  std::string appName;
  int64_t pid = 0;
  std::string title;
  Bounds bounds;
  bool minimized = false;
  bool onScreen = true;

  Json toJson() const {
    Json o = Json::makeObject();
    o.objVal["windowId"] = Json::makeInt(windowId);
    o.objVal["appName"] = Json::makeString(appName);
    o.objVal["pid"] = Json::makeInt(pid);
    o.objVal["title"] = Json::makeString(title);
    o.objVal["bounds"] = bounds.toJson();
    o.objVal["minimized"] = Json::makeBool(minimized);
    o.objVal["onScreen"] = Json::makeBool(onScreen);
    return o;
  }
};

std::string processNameOfPid(int64_t pid) {
  if (pid <= 0) return "Unknown";
  std::ifstream f("/proc/" + std::to_string(pid) + "/comm");
  std::string name;
  if (std::getline(f, name)) {
    name = trimAscii(name);
    if (!name.empty()) return name;
  }
  return "Unknown";
}

class PersistentAtSpiWorker {
 public:
  PersistentAtSpiWorker() = default;
  ~PersistentAtSpiWorker() { shutdown(); }

  Json request(const Json& req, int timeoutMs = 10000) {
    std::lock_guard<std::mutex> lock(mu_);
    if (!ensureRunningLocked()) {
      throw HelperError("Failed to start persistent AT-SPI2 worker process.");
    }
    std::string payload = serializeJson(req) + "\n";
    size_t written = 0;
    while (written < payload.size()) {
      ssize_t n = write(inFd_, payload.data() + written, payload.size() - written);
      if (n <= 0) {
        terminateLocked();
        throw HelperError("AT-SPI2 worker stdin pipe closed unexpectedly.");
      }
      written += static_cast<size_t>(n);
    }

    std::string line;
    int elapsed = 0;
    constexpr int kStepMs = 25;
    while (elapsed < timeoutMs) {
      size_t nl = readBuf_.find('\n');
      if (nl != std::string::npos) {
        line = readBuf_.substr(0, nl);
        readBuf_.erase(0, nl + 1);
        break;
      }
      struct pollfd pfd{};
      pfd.fd = outFd_;
      pfd.events = POLLIN;
      int rc = poll(&pfd, 1, kStepMs);
      if (rc == 0) {
        elapsed += kStepMs;
        continue;
      }
      if (rc < 0) {
        terminateLocked();
        throw HelperError("poll() failed waiting for AT-SPI2 worker.");
      }
      char buf[8192];
      ssize_t n = read(outFd_, buf, sizeof(buf));
      if (n > 0) {
        readBuf_.append(buf, static_cast<size_t>(n));
      } else if (n == 0) {
        terminateLocked();
        throw HelperError("AT-SPI2 worker exited unexpectedly.");
      }
    }
    if (line.empty() && elapsed >= timeoutMs) {
      terminateLocked();
      throw HelperError("AT-SPI2 worker timed out.");
    }
    JsonParser p(trimAscii(line));
    auto parsed = p.parse();
    if (!parsed || !parsed->isObject()) {
      throw HelperError("AT-SPI2 worker returned invalid JSON.");
    }
    return *parsed;
  }

  void shutdown() {
    std::lock_guard<std::mutex> lock(mu_);
    terminateLocked();
  }

 private:
  std::mutex mu_;
  pid_t pid_ = -1;
  int inFd_ = -1;
  int outFd_ = -1;
  std::string readBuf_;

  bool ensureRunningLocked() {
    if (pid_ > 0) {
      int status = 0;
      pid_t w = waitpid(pid_, &status, WNOHANG);
      if (w == 0) return true;
      pid_ = -1;
      if (inFd_ >= 0) { close(inFd_); inFd_ = -1; }
      if (outFd_ >= 0) { close(outFd_); outFd_ = -1; }
      readBuf_.clear();
    }
    int inPipe[2] = {-1, -1};
    int outPipe[2] = {-1, -1};
    if (pipe(inPipe) != 0 || pipe(outPipe) != 0) {
      if (inPipe[0] >= 0) { close(inPipe[0]); close(inPipe[1]); }
      if (outPipe[0] >= 0) { close(outPipe[0]); close(outPipe[1]); }
      return false;
    }
    pid_t child = fork();
    if (child < 0) {
      close(inPipe[0]); close(inPipe[1]);
      close(outPipe[0]); close(outPipe[1]);
      return false;
    }
    if (child == 0) {
      dup2(inPipe[0], STDIN_FILENO);
      dup2(outPipe[1], STDOUT_FILENO);
      int nullFd = open("/dev/null", O_WRONLY);
      if (nullFd >= 0) {
        dup2(nullFd, STDERR_FILENO);
        close(nullFd);
      }
      close(inPipe[0]); close(inPipe[1]);
      close(outPipe[0]); close(outPipe[1]);
      execlp("python3", "python3", "-u", "-c", kAtSpiScript, static_cast<char*>(nullptr));
      _exit(127);
    }
    close(inPipe[0]);
    close(outPipe[1]);
    fcntl(outPipe[0], F_SETFL, O_NONBLOCK);
    pid_ = child;
    inFd_ = inPipe[1];
    outFd_ = outPipe[0];
    readBuf_.clear();
    return true;
  }

  void terminateLocked() {
    if (inFd_ >= 0) {
      const char* bye = "{\"op\":\"shutdown\"}\n";
      (void)write(inFd_, bye, std::strlen(bye));
      close(inFd_);
      inFd_ = -1;
    }
    if (outFd_ >= 0) {
      close(outFd_);
      outFd_ = -1;
    }
    if (pid_ > 0) {
      kill(pid_, SIGTERM);
      int st = 0;
      waitpid(pid_, &st, 0);
      pid_ = -1;
    }
    readBuf_.clear();
  }
};

class LinuxDesktopController {
 public:
  explicit LinuxDesktopController(LinuxCapabilities cap) : cap_(std::move(cap)) {}
  ~LinuxDesktopController() { shutdown(); }

  void shutdown() { atSpiWorker_.shutdown(); }

  const LinuxCapabilities& capabilities() const { return cap_; }

  Json buildDoctorReport() const {
    Json r = Json::makeObject();
    r.objVal["supported"] = Json::makeBool(true);
    r.objVal["platform"] = Json::makeString("linux");
    r.objVal["helperAvailable"] = Json::makeBool(true);

    bool hasDisplay = cap_.server != DisplayServer::Headless;
    bool axOk = hasDisplay && cap_.hasAtSpi;
    bool capOk = cap_.canCapture();
    bool pointerOk = cap_.canInjectPointer();
    bool keyboardOk = cap_.canInjectKeyboard();

    r.objVal["accessibility"] = Json::makeString(axOk ? "granted" : "denied");
    r.objVal["screenRecording"] = Json::makeString(capOk ? "granted" : "denied");

    if (!hasDisplay) {
      r.objVal["reason"] = Json::makeString("No active Linux display session (WAYLAND_DISPLAY and DISPLAY are unset).");
      r.objVal["guidance"] = Json::makeString("Run inside a Wayland or X11 desktop session (or start Xvfb and export DISPLAY) and run /computer-use doctor again.");
    } else if (!axOk || !capOk || !pointerOk || !keyboardOk) {
      std::vector<std::string> missing;
      if (!axOk) missing.push_back("AT-SPI2 (python3-gi, gir1.2-atspi-2.0)");
      if (!capOk) missing.push_back(cap_.server == DisplayServer::Wayland ? "screenshot tool (grim or gnome-screenshot)" : "screenshot tool (imagemagick/import, maim, scrot, or gnome-screenshot)");
      if (!pointerOk) missing.push_back(cap_.server == DisplayServer::Wayland ? "Wayland pointer tool (ydotool)" : "X11 input tool (xdotool)");
      if (!keyboardOk && pointerOk) missing.push_back(cap_.server == DisplayServer::Wayland ? "Wayland keyboard tool (wtype or ydotool)" : "X11 input tool (xdotool)");
      std::string joined;
      for (size_t i = 0; i < missing.size(); ++i) {
        if (i > 0) joined += ", ";
        joined += missing[i];
      }
      r.objVal["reason"] = Json::makeString("Linux (" + cap_.serverName() + ") missing desktop dependencies: " + joined);
      r.objVal["guidance"] = Json::makeString("Install the missing packages for your " + cap_.serverName() + " session (" + joined + ") and run /computer-use doctor again.");
    }
    return r;
  }

  std::vector<WindowInfo> listWindows() const {
    if (cap_.server == DisplayServer::Headless) return {};
    if (cap_.server == DisplayServer::Wayland) {
      if (cap_.hasHyprctl) {
        auto wins = listHyprlandWindows();
        if (!wins.empty()) return wins;
      }
      if (cap_.hasSwaymsg) {
        auto wins = listSwayWindows();
        if (!wins.empty()) return wins;
      }
      if (cap_.hasAtSpi) return listAtSpiWindows();
      if (cap_.hasWmctrl && !envOf("DISPLAY").empty()) return listWmctrlWindows();
      return {};
    }
    if (cap_.hasWmctrl) {
      auto wins = listWmctrlWindows();
      if (!wins.empty()) return wins;
    }
    if (cap_.hasAtSpi) return listAtSpiWindows();
    return {};
  }

  WindowInfo resolveWindow(std::optional<int64_t> windowId, std::optional<std::string> appName) const {
    auto windows = listWindows();
    if (windowId.has_value()) {
      for (const auto& w : windows) {
        if (w.windowId == *windowId) {
          if (w.minimized) throw HelperError("Window " + std::to_string(*windowId) + " (" + w.appName + ") is minimized.");
          return w;
        }
      }
      throw HelperError("Window " + std::to_string(*windowId) + " was not found or has closed.");
    }
    if (appName.has_value()) {
      std::string needle = toLowerAscii(trimAscii(*appName));
      if (!needle.empty()) {
        for (const auto& w : windows) {
          if (!w.minimized && toLowerAscii(w.appName) == needle) return w;
        }
        for (const auto& w : windows) {
          if (!w.minimized && toLowerAscii(w.appName).find(needle) != std::string::npos) return w;
        }
        throw HelperError("No open, unminimized window found for app \"" + *appName + "\".");
      }
    }
    throw HelperError("Either windowId or appName is required.");
  }

  Json inspectWindowAx(const WindowInfo& win, int maxDepth) const {
    if (!cap_.hasAtSpi) return Json::makeArray();
    Json req = Json::makeObject();
    req.objVal["op"] = Json::makeString("inspect");
    req.objVal["pid"] = Json::makeInt(win.pid);
    req.objVal["appName"] = Json::makeString(win.appName);
    req.objVal["title"] = Json::makeString(win.title);
    req.objVal["maxDepth"] = Json::makeInt(maxDepth);
    Json resp = runAtSpi(req);
    if (resp.getBool("ok").value_or(false)) {
      if (const Json* tree = resp.get("axTree"); tree && tree->isArray()) return *tree;
    }
    return Json::makeArray();
  }

  Json captureScreenshot(const WindowInfo& win) const {
    if (!cap_.canCapture()) {
      throw HelperError("No screenshot backend available for Linux (" + cap_.serverName() + ").");
    }
    std::string pngBytes;
    if (cap_.server == DisplayServer::Wayland) {
      if (cap_.hasGrim) {
        std::vector<std::string> cmd = {"grim"};
        if (win.bounds.width >= 2 && win.bounds.height >= 2) {
          cmd.push_back("-g");
          cmd.push_back(std::to_string(static_cast<int>(win.bounds.x)) + "," +
                        std::to_string(static_cast<int>(win.bounds.y)) + " " +
                        std::to_string(static_cast<int>(win.bounds.width)) + "x" +
                        std::to_string(static_cast<int>(win.bounds.height)));
        }
        cmd.push_back("-");
        auto res = runCommand(cmd);
        if (res.exitCode == 0 && !res.stdoutData.empty()) pngBytes = std::move(res.stdoutData);
      }
      if (pngBytes.empty() && cap_.hasGnomeScreenshot) {
        pngBytes = captureToTempFile([](const std::string& path) {
          return runCommand({"gnome-screenshot", "-w", "-f", path}).exitCode == 0;
        });
      }
    } else {
      if (cap_.hasImport) {
        auto res = runCommand({"import", "-window", std::to_string(win.windowId), "png:-"});
        if (res.exitCode == 0 && !res.stdoutData.empty()) pngBytes = std::move(res.stdoutData);
      }
      if (pngBytes.empty() && cap_.hasMaim) {
        auto res = runCommand({"maim", "-i", std::to_string(win.windowId)});
        if (res.exitCode == 0 && !res.stdoutData.empty()) pngBytes = std::move(res.stdoutData);
      }
      if (pngBytes.empty() && cap_.hasScrot) {
        pngBytes = captureToTempFile([](const std::string& path) {
          return runCommand({"scrot", "-u", path}).exitCode == 0;
        });
      }
      if (pngBytes.empty() && cap_.hasGnomeScreenshot) {
        pngBytes = captureToTempFile([](const std::string& path) {
          return runCommand({"gnome-screenshot", "-w", "-f", path}).exitCode == 0;
        });
      }
    }
    if (pngBytes.empty()) throw HelperError("Failed to capture screenshot for window " + std::to_string(win.windowId) + ".");
    Json out = Json::makeObject();
    out.objVal["mediaType"] = Json::makeString("image/png");
    out.objVal["data"] = Json::makeString(base64Encode(reinterpret_cast<const uint8_t*>(pngBytes.data()), pngBytes.size()));
    return out;
  }

  void focusWindow(int64_t windowId) const {
    WindowInfo win = resolveWindow(windowId, std::nullopt);
    activateWindow(win);
  }

  Json performAct(const Json& input) const {
    auto actionOpt = input.getString("action");
    if (!actionOpt.has_value()) throw HelperError("Missing action parameter.");
    const std::string& action = *actionOpt;

    if (action == "launch_app") {
      return launchApp(input.getString("appName"), input.getString("bundleId"));
    }

    WindowInfo win = resolveWindow(input.getInt("windowId"), input.getString("appName"));

    if (action == "ax_press") {
      auto pathOpt = input.getString("elementPath");
      if (!pathOpt.has_value()) throw HelperError("ax_press requires elementPath.");
      if (!cap_.hasAtSpi) throw HelperError("AT-SPI2 is unavailable on this Linux session.");
      Json req = Json::makeObject();
      req.objVal["op"] = Json::makeString("ax_press");
      req.objVal["pid"] = Json::makeInt(win.pid);
      req.objVal["appName"] = Json::makeString(win.appName);
      req.objVal["title"] = Json::makeString(win.title);
      req.objVal["elementPath"] = Json::makeString(*pathOpt);
      Json resp = runAtSpi(req);
      if (!resp.getBool("ok").value_or(false)) {
        throw HelperError(resp.getString("error").value_or("AT-SPI2 press failed."));
      }
      return makeActResult("Pressed element " + *pathOpt, win, false, centerCursorFromJson(resp.get("frame"), win.bounds));
    }

    if (action == "ax_set_value") {
      auto pathOpt = input.getString("elementPath");
      auto valOpt = input.getString("value");
      if (!pathOpt || !valOpt) throw HelperError("ax_set_value requires elementPath and value.");
      if (!cap_.hasAtSpi) throw HelperError("AT-SPI2 is unavailable on this Linux session.");
      Json req = Json::makeObject();
      req.objVal["op"] = Json::makeString("ax_set_value");
      req.objVal["pid"] = Json::makeInt(win.pid);
      req.objVal["appName"] = Json::makeString(win.appName);
      req.objVal["title"] = Json::makeString(win.title);
      req.objVal["elementPath"] = Json::makeString(*pathOpt);
      req.objVal["value"] = Json::makeString(*valOpt);
      Json resp = runAtSpi(req);
      if (!resp.getBool("ok").value_or(false)) {
        throw HelperError(resp.getString("error").value_or("AT-SPI2 set_value failed."));
      }
      return makeActResult("Set value on " + *pathOpt, win, false, centerCursorFromJson(resp.get("frame"), win.bounds));
    }

    if (action == "ax_menu") {
      const Json* arr = input.get("menuPath");
      if (!arr || !arr->isArray() || arr->arrVal.empty()) throw HelperError("ax_menu requires non-empty menuPath.");
      if (!cap_.hasAtSpi) throw HelperError("AT-SPI2 is unavailable on this Linux session.");
      Json req = Json::makeObject();
      req.objVal["op"] = Json::makeString("ax_menu");
      req.objVal["pid"] = Json::makeInt(win.pid);
      req.objVal["appName"] = Json::makeString(win.appName);
      req.objVal["title"] = Json::makeString(win.title);
      req.objVal["menuPath"] = *arr;
      Json resp = runAtSpi(req);
      if (!resp.getBool("ok").value_or(false)) {
        throw HelperError(resp.getString("error").value_or("AT-SPI2 menu action failed."));
      }
      std::string joined;
      for (size_t i = 0; i < arr->arrVal.size(); ++i) {
        if (i > 0) joined += " > ";
        joined += arr->arrVal[i].strVal;
      }
      return makeActResult("Triggered menu " + joined, win, false, std::nullopt);
    }

    if (action == "click" || action == "double_click" || action == "right_click") {
      if (!cap_.canInjectPointer()) {
        throw HelperError("No pointer injection tool available for Linux (" + cap_.serverName() + "). Install ydotool (Wayland) or xdotool (X11).");
      }
      auto xOpt = input.getNumber("x");
      auto yOpt = input.getNumber("y");
      if (!xOpt || !yOpt) throw HelperError(action + " requires x and y coordinates.");
      activateWindow(win);
      int sx = static_cast<int>(std::lround(win.bounds.x + *xOpt));
      int sy = static_cast<int>(std::lround(win.bounds.y + *yOpt));
      performClick(sx, sy, action == "right_click", action == "double_click" ? 2 : 1);
      return makeActResult(action + " at (" + std::to_string(static_cast<int>(*xOpt)) + ", " + std::to_string(static_cast<int>(*yOpt)) + ")", win, true, std::make_pair(*xOpt, *yOpt));
    }

    if (action == "drag") {
      if (!cap_.canInjectPointer()) {
        throw HelperError("No pointer injection tool available for Linux (" + cap_.serverName() + "). Install ydotool (Wayland) or xdotool (X11).");
      }
      auto xOpt = input.getNumber("x");
      auto yOpt = input.getNumber("y");
      auto txOpt = input.getNumber("toX");
      auto tyOpt = input.getNumber("toY");
      if (!xOpt || !yOpt || !txOpt || !tyOpt) throw HelperError("drag requires x, y, toX, and toY.");
      activateWindow(win);
      performDrag(
          static_cast<int>(std::lround(win.bounds.x + *xOpt)),
          static_cast<int>(std::lround(win.bounds.y + *yOpt)),
          static_cast<int>(std::lround(win.bounds.x + *txOpt)),
          static_cast<int>(std::lround(win.bounds.y + *tyOpt)));
      return makeActResult("Dragged from (" + std::to_string(static_cast<int>(*xOpt)) + ", " + std::to_string(static_cast<int>(*yOpt)) + ") to (" + std::to_string(static_cast<int>(*txOpt)) + ", " + std::to_string(static_cast<int>(*tyOpt)) + ")", win, true, std::make_pair(*txOpt, *tyOpt));
    }

    if (action == "type") {
      if (!cap_.canInjectKeyboard()) {
        throw HelperError("No keyboard injection tool available for Linux (" + cap_.serverName() + "). Install wtype/ydotool (Wayland) or xdotool (X11).");
      }
      auto textOpt = input.getString("text");
      if (!textOpt) throw HelperError("type requires text.");
      activateWindow(win);
      performType(*textOpt);
      return makeActResult("Typed " + std::to_string(textOpt->size()) + " byte(s)", win, true, std::nullopt);
    }

    if (action == "key") {
      if (!cap_.canInjectKeyboard()) {
        throw HelperError("No keyboard injection tool available for Linux (" + cap_.serverName() + "). Install wtype/ydotool (Wayland) or xdotool (X11).");
      }
      auto keyOpt = input.getString("key");
      if (!keyOpt) throw HelperError("key requires key name.");
      std::vector<std::string> mods;
      if (const Json* m = input.get("modifiers"); m && m->isArray()) {
        for (const auto& entry : m->arrVal) if (entry.isString()) mods.push_back(entry.strVal);
      }
      activateWindow(win);
      performKey(*keyOpt, mods);
      return makeActResult("Pressed key " + *keyOpt, win, true, std::nullopt);
    }

    if (action == "scroll") {
      if (!cap_.canInjectPointer()) {
        throw HelperError("No pointer injection tool available for Linux (" + cap_.serverName() + "). Install ydotool (Wayland) or xdotool (X11).");
      }
      int dx = static_cast<int>(input.getNumber("deltaX").value_or(0.0));
      int dy = static_cast<int>(input.getNumber("deltaY").value_or(-3.0));
      activateWindow(win);
      if (auto xOpt = input.getNumber("x"), yOpt = input.getNumber("y"); xOpt && yOpt) {
        performMove(static_cast<int>(std::lround(win.bounds.x + *xOpt)), static_cast<int>(std::lround(win.bounds.y + *yOpt)));
      }
      performScroll(dx, dy);
      return makeActResult("Scrolled (dx=" + std::to_string(dx) + ", dy=" + std::to_string(dy) + ")", win, true, std::nullopt);
    }

    throw HelperError("Unsupported action \"" + action + "\".");
  }

 private:
  LinuxCapabilities cap_;
  mutable PersistentAtSpiWorker atSpiWorker_;

  Json runAtSpi(const Json& req) const {
    return atSpiWorker_.request(req, 10000);
  }

  std::vector<WindowInfo> listAtSpiWindows() const {
    Json req = Json::makeObject();
    req.objVal["op"] = Json::makeString("list_windows");
    try {
      Json resp = runAtSpi(req);
      const Json* arr = resp.get("windows");
      if (!arr || !arr->isArray()) return {};
      std::vector<WindowInfo> out;
      for (const auto& item : arr->arrVal) {
        if (!item.isObject()) continue;
        WindowInfo w;
        w.windowId = item.getInt("windowId").value_or(0);
        w.appName = item.getString("appName").value_or("Unknown");
        w.pid = item.getInt("pid").value_or(0);
        w.title = item.getString("title").value_or("");
        if (const Json* b = item.get("bounds"); b && b->isObject()) {
          w.bounds.x = b->getNumber("x").value_or(0);
          w.bounds.y = b->getNumber("y").value_or(0);
          w.bounds.width = b->getNumber("width").value_or(0);
          w.bounds.height = b->getNumber("height").value_or(0);
        }
        w.minimized = item.getBool("minimized").value_or(false);
        w.onScreen = item.getBool("onScreen").value_or(true);
        out.push_back(std::move(w));
      }
      return out;
    } catch (...) {
      return {};
    }
  }

  std::vector<WindowInfo> listWmctrlWindows() const {
    auto res = runCommand({"wmctrl", "-lpG"});
    if (res.exitCode != 0) return {};
    std::vector<WindowInfo> out;
    std::stringstream ss(res.stdoutData);
    std::string line;
    while (std::getline(ss, line)) {
      std::istringstream ls(line);
      std::string widHex, desktop, pidStr, xStr, yStr, wStr, hStr, host;
      if (!(ls >> widHex >> desktop >> pidStr >> xStr >> yStr >> wStr >> hStr >> host)) continue;
      std::string title;
      std::getline(ls, title);
      title = trimAscii(title);
      int64_t wid = std::strtoll(widHex.c_str(), nullptr, 16);
      int64_t pid = std::strtoll(pidStr.c_str(), nullptr, 10);
      WindowInfo w;
      w.windowId = wid;
      w.pid = pid;
      w.appName = processNameOfPid(pid);
      w.title = title;
      w.bounds = {std::strtod(xStr.c_str(), nullptr), std::strtod(yStr.c_str(), nullptr), std::strtod(wStr.c_str(), nullptr), std::strtod(hStr.c_str(), nullptr)};
      w.minimized = (desktop == "-1");
      w.onScreen = !w.minimized;
      if (w.bounds.width >= 2 && w.bounds.height >= 2) out.push_back(std::move(w));
    }
    return out;
  }

  std::vector<WindowInfo> listHyprlandWindows() const {
    auto res = runCommand({"hyprctl", "clients", "-j"});
    if (res.exitCode != 0) return {};
    JsonParser p(trimAscii(res.stdoutData));
    auto parsed = p.parse();
    if (!parsed || !parsed->isArray()) return {};
    std::vector<WindowInfo> out;
    int64_t fallbackId = 1;
    for (const auto& c : parsed->arrVal) {
      if (!c.isObject()) continue;
      WindowInfo w;
      w.pid = c.getInt("pid").value_or(0);
      w.windowId = w.pid > 0 ? w.pid : fallbackId++;
      w.appName = c.getString("class").value_or(processNameOfPid(w.pid));
      w.title = c.getString("title").value_or("");
      if (const Json* at = c.get("at"); at && at->isArray() && at->arrVal.size() >= 2) {
        w.bounds.x = at->arrVal[0].numVal;
        w.bounds.y = at->arrVal[1].numVal;
      }
      if (const Json* sz = c.get("size"); sz && sz->isArray() && sz->arrVal.size() >= 2) {
        w.bounds.width = sz->arrVal[0].numVal;
        w.bounds.height = sz->arrVal[1].numVal;
      }
      w.minimized = c.getBool("hidden").value_or(false);
      w.onScreen = !w.minimized;
      if (w.bounds.width >= 2 && w.bounds.height >= 2) out.push_back(std::move(w));
    }
    return out;
  }

  static void collectSwayNodes(const Json& node, std::vector<WindowInfo>& out) {
    if (!node.isObject()) return;
    if (auto pidOpt = node.getInt("pid"); pidOpt && *pidOpt > 0) {
      WindowInfo w;
      w.windowId = node.getInt("id").value_or(*pidOpt);
      w.pid = *pidOpt;
      w.appName = node.getString("app_id").value_or(processNameOfPid(w.pid));
      w.title = node.getString("name").value_or("");
      if (const Json* rect = node.get("rect"); rect && rect->isObject()) {
        w.bounds.x = rect->getNumber("x").value_or(0);
        w.bounds.y = rect->getNumber("y").value_or(0);
        w.bounds.width = rect->getNumber("width").value_or(0);
        w.bounds.height = rect->getNumber("height").value_or(0);
      }
      w.onScreen = node.getBool("visible").value_or(true);
      w.minimized = !w.onScreen;
      if (w.bounds.width >= 2 && w.bounds.height >= 2) out.push_back(std::move(w));
    }
    for (const char* key : {"nodes", "floating_nodes"}) {
      if (const Json* arr = node.get(key); arr && arr->isArray()) {
        for (const auto& ch : arr->arrVal) collectSwayNodes(ch, out);
      }
    }
  }

  std::vector<WindowInfo> listSwayWindows() const {
    auto res = runCommand({"swaymsg", "-t", "get_tree"});
    if (res.exitCode != 0) return {};
    JsonParser p(trimAscii(res.stdoutData));
    auto parsed = p.parse();
    if (!parsed) return {};
    std::vector<WindowInfo> out;
    collectSwayNodes(*parsed, out);
    return out;
  }

  template <typename Fn>
  static std::string captureToTempFile(Fn fn) {
    char tmpl[] = "/tmp/momonga-cu-XXXXXX.png";
    int fd = mkstemps(tmpl, 4);
    if (fd < 0) return {};
    close(fd);
    std::string path(tmpl);
    std::string data;
    if (fn(path)) {
      std::ifstream f(path, std::ios::binary);
      std::ostringstream ss;
      ss << f.rdbuf();
      data = ss.str();
    }
    unlink(path.c_str());
    return data;
  }

  void activateWindow(const WindowInfo& win) const {
    if (cap_.server == DisplayServer::Wayland) {
      if (cap_.hasHyprctl && win.pid > 0) {
        runCommand({"hyprctl", "dispatch", "focuswindow", "pid:" + std::to_string(win.pid)});
      } else if (cap_.hasSwaymsg && win.pid > 0) {
        runCommand({"swaymsg", "[pid=" + std::to_string(win.pid) + "] focus"});
      } else if (cap_.hasXdotool && !envOf("DISPLAY").empty()) {
        runCommand({"xdotool", "windowactivate", "--sync", std::to_string(win.windowId)});
      }
    } else if (cap_.hasXdotool) {
      runCommand({"xdotool", "windowactivate", "--sync", std::to_string(win.windowId)});
    } else if (cap_.hasWmctrl) {
      runCommand({"wmctrl", "-ia", std::to_string(win.windowId)});
    }
    usleep(80000);
  }

  void performMove(int sx, int sy) const {
    if (cap_.server == DisplayServer::Wayland && cap_.hasYdotool) {
      runCommand({"ydotool", "mousemove", "--absolute", "-x", std::to_string(sx), "-y", std::to_string(sy)});
      return;
    }
    if (cap_.hasXdotool) {
      runCommand({"xdotool", "mousemove", "--sync", std::to_string(sx), std::to_string(sy)});
    }
  }

  void performClick(int sx, int sy, bool right, int clicks) const {
    performMove(sx, sy);
    if (cap_.server == DisplayServer::Wayland && cap_.hasYdotool) {
      const char* code = right ? "0xC1" : "0xC0";
      for (int i = 0; i < clicks; ++i) {
        runCommand({"ydotool", "click", code});
        if (i + 1 < clicks) usleep(30000);
      }
      return;
    }
    if (cap_.hasXdotool) {
      runCommand({"xdotool", "click", "--repeat", std::to_string(clicks), right ? "3" : "1"});
      return;
    }
    throw HelperError("No pointer click tool available (install xdotool for X11 or ydotool for Wayland).");
  }

  void performDrag(int sx, int sy, int ex, int ey) const {
    if (cap_.server == DisplayServer::Wayland && cap_.hasYdotool) {
      performMove(sx, sy);
      runCommand({"ydotool", "click", "0x40"});
      usleep(30000);
      performMove(ex, ey);
      usleep(30000);
      runCommand({"ydotool", "click", "0x80"});
      return;
    }
    if (cap_.hasXdotool) {
      runCommand({"xdotool", "mousemove", "--sync", std::to_string(sx), std::to_string(sy), "mousedown", "1", "mousemove", "--sync", std::to_string(ex), std::to_string(ey), "mouseup", "1"});
      return;
    }
    throw HelperError("No drag tool available (install xdotool for X11 or ydotool for Wayland).");
  }

  void performType(const std::string& text) const {
    if (cap_.server == DisplayServer::Wayland) {
      if (cap_.hasWtype) {
        auto r = runCommand({"wtype", "--", text});
        if (r.exitCode == 0) return;
      }
      if (cap_.hasYdotool) {
        auto r = runCommand({"ydotool", "type", "--", text});
        if (r.exitCode == 0) return;
      }
    }
    if (cap_.hasXdotool) {
      auto r = runCommand({"xdotool", "type", "--clearmodifiers", "--delay", "12", "--", text});
      if (r.exitCode == 0) return;
    }
    throw HelperError("Failed to inject typed text on Linux (" + cap_.serverName() + ").");
  }

  static std::string mapXKeyName(const std::string& key) {
    std::string k = toLowerAscii(key);
    if (k == "return" || k == "enter") return "Return";
    if (k == "tab") return "Tab";
    if (k == "space") return "space";
    if (k == "backspace") return "BackSpace";
    if (k == "delete") return "Delete";
    if (k == "escape" || k == "esc") return "Escape";
    if (k == "left") return "Left";
    if (k == "right") return "Right";
    if (k == "up") return "Up";
    if (k == "down") return "Down";
    return key;
  }

  void performKey(const std::string& key, const std::vector<std::string>& modifiers) const {
    if (cap_.server == DisplayServer::Wayland && cap_.hasWtype) {
      std::vector<std::string> cmd = {"wtype"};
      for (const auto& m : modifiers) {
        std::string lm = toLowerAscii(m);
        if (lm == "ctrl" || lm == "control") { cmd.push_back("-M"); cmd.push_back("ctrl"); }
        else if (lm == "shift") { cmd.push_back("-M"); cmd.push_back("shift"); }
        else if (lm == "alt" || lm == "option") { cmd.push_back("-M"); cmd.push_back("alt"); }
        else if (lm == "super" || lm == "cmd" || lm == "command" || lm == "meta") { cmd.push_back("-M"); cmd.push_back("logo"); }
      }
      cmd.push_back("-k");
      cmd.push_back(mapXKeyName(key));
      auto r = runCommand(cmd);
      if (r.exitCode == 0) return;
    }
    if (cap_.hasXdotool) {
      std::string combo;
      for (const auto& m : modifiers) {
        std::string lm = toLowerAscii(m);
        if (lm == "ctrl" || lm == "control") combo += "ctrl+";
        else if (lm == "shift") combo += "shift+";
        else if (lm == "alt" || lm == "option") combo += "alt+";
        else if (lm == "super" || lm == "cmd" || lm == "command" || lm == "meta") combo += "super+";
      }
      combo += mapXKeyName(key);
      auto r = runCommand({"xdotool", "key", "--clearmodifiers", combo});
      if (r.exitCode == 0) return;
    }
    throw HelperError("Failed to inject key event on Linux (" + cap_.serverName() + ").");
  }

  void performScroll(int dx, int dy) const {
    if (cap_.hasXdotool) {
      if (dy != 0) runCommand({"xdotool", "click", "--repeat", std::to_string(std::abs(dy)), dy > 0 ? "4" : "5"});
      if (dx != 0) runCommand({"xdotool", "click", "--repeat", std::to_string(std::abs(dx)), dx > 0 ? "7" : "6"});
      return;
    }
    if (cap_.server == DisplayServer::Wayland && cap_.hasYdotool) {
      runCommand({"ydotool", "mousemove", "--wheel", "-x", std::to_string(dx), "-y", std::to_string(dy)});
      return;
    }
    throw HelperError("No scroll backend available for Linux (" + cap_.serverName() + ").");
  }

  Json launchApp(std::optional<std::string> appName, std::optional<std::string> bundleId) const {
    std::string target = appName.has_value() && !appName->empty() ? *appName : bundleId.value_or("");
    if (target.empty()) throw HelperError("Application name is required for launch_app.");
    pid_t pid = fork();
    if (pid == 0) {
      setsid();
      int nullFd = open("/dev/null", O_RDWR);
      if (nullFd >= 0) {
        dup2(nullFd, STDIN_FILENO);
        dup2(nullFd, STDOUT_FILENO);
        dup2(nullFd, STDERR_FILENO);
        close(nullFd);
      }
      if (hasProgram("gtk-launch") && target.find('/') == std::string::npos) {
        execlp("gtk-launch", "gtk-launch", target.c_str(), static_cast<char*>(nullptr));
      }
      execlp(target.c_str(), target.c_str(), static_cast<char*>(nullptr));
      _exit(127);
    }
    usleep(300000);
    auto windows = listWindows();
    std::string lower = toLowerAscii(target);
    const WindowInfo* found = nullptr;
    for (const auto& w : windows) {
      if (toLowerAscii(w.appName).find(lower) != std::string::npos) {
        found = &w;
        break;
      }
    }
    Json o = Json::makeObject();
    o.objVal["performed"] = Json::makeString("Launched " + target);
    o.objVal["appName"] = Json::makeString(found ? found->appName : target);
    if (found) {
      o.objVal["windowId"] = Json::makeInt(found->windowId);
      o.objVal["windowTitle"] = Json::makeString(found->title);
    }
    o.objVal["focusSwitched"] = Json::makeBool(false);
    return o;
  }

  static Json makeActResult(const std::string& performed, const WindowInfo& win, bool focusSwitched, std::optional<std::pair<double, double>> cursor) {
    Json o = Json::makeObject();
    o.objVal["performed"] = Json::makeString(performed);
    o.objVal["appName"] = Json::makeString(win.appName);
    o.objVal["windowId"] = Json::makeInt(win.windowId);
    o.objVal["windowTitle"] = Json::makeString(win.title);
    o.objVal["focusSwitched"] = Json::makeBool(focusSwitched);
    if (cursor.has_value()) {
      Json c = Json::makeObject();
      c.objVal["x"] = Json::makeNumber(cursor->first);
      c.objVal["y"] = Json::makeNumber(cursor->second);
      o.objVal["cursor"] = std::move(c);
    }
    return o;
  }

  static std::optional<std::pair<double, double>> centerCursorFromJson(const Json* frame, const Bounds& winBounds) {
    if (!frame || !frame->isObject()) return std::nullopt;
    auto x = frame->getNumber("x");
    auto y = frame->getNumber("y");
    auto w = frame->getNumber("width");
    auto h = frame->getNumber("height");
    if (!x || !y || !w || !h || *w <= 0 || *h <= 0) return std::nullopt;
    return std::make_pair((*x + *w / 2.0) - winBounds.x, (*y + *h / 2.0) - winBounds.y);
  }
};

// ---------------------------------------------------------------------------
// JSON-RPC Dispatcher
// ---------------------------------------------------------------------------

Json dispatchMethod(const std::string& method, const Json& params, LinuxDesktopController& desktop, LinuxViewerController& viewer) {
  if (method == "doctor") {
    return desktop.buildDoctorReport();
  }
  if (method == "windows.list") {
    Json arr = Json::makeArray();
    for (const auto& w : desktop.listWindows()) arr.arrVal.push_back(w.toJson());
    return arr;
  }
  if (method == "observe") {
    std::string sessionKey = params.getString("sessionKey").value_or("default");
    bool includeScreenshot = params.getBool("includeScreenshot").value_or(true);
    int maxDepth = static_cast<int>(params.getInt("maxDepth").value_or(4));
    WindowInfo win = desktop.resolveWindow(params.getInt("windowId"), params.getString("appName"));
    Json axTree = desktop.inspectWindowAx(win, maxDepth);
    std::optional<Json> screenshot;
    std::optional<std::string> note;
    if (includeScreenshot) {
      try {
        screenshot = desktop.captureScreenshot(win);
      } catch (const std::exception& e) {
        note = e.what();
      }
    }
    viewer.updateSession(sessionKey, win.appName, win.title, "active");

    Json out = Json::makeObject();
    Json wins = Json::makeArray();
    wins.arrVal.push_back(win.toJson());
    out.objVal["windows"] = std::move(wins);
    out.objVal["window"] = win.toJson();
    out.objVal["axTree"] = std::move(axTree);
    if (screenshot.has_value()) out.objVal["screenshot"] = std::move(*screenshot);
    if (note.has_value()) out.objVal["note"] = Json::makeString(*note);
    return out;
  }
  if (method == "act") {
    std::string sessionKey = params.getString("sessionKey").value_or("default");
    const Json* input = params.get("input");
    Json empty = Json::makeObject();
    Json result = desktop.performAct(input ? *input : empty);
    viewer.updateSession(sessionKey, result.getString("appName").value_or(""), result.getString("windowTitle").value_or(""), "active");
    return result;
  }
  if (method == "viewer.open") {
    viewer.openWindow();
    return Json::makeNull();
  }
  if (method == "viewer.close") {
    viewer.closeWindow();
    return Json::makeNull();
  }
  if (method == "viewer.updateSession") {
    viewer.updateSession(
        params.getString("sessionKey").value_or("default"),
        params.getString("appName").value_or(""),
        params.getString("windowTitle").value_or(""),
        params.getString("state").value_or("active"));
    return Json::makeNull();
  }
  if (method == "viewer.preview") {
    viewer.setPreview(
        params.getString("sessionKey").value_or("default"),
        params.getString("summary").value_or("Pending action"),
        params.getBool("highRisk").value_or(false));
    return Json::makeNull();
  }
  if (method == "viewer.clearPreview") {
    viewer.clearPreview();
    return Json::makeNull();
  }
  if (method == "window.focus") {
    if (auto wid = params.getInt("windowId"); wid.has_value()) desktop.focusWindow(*wid);
    return Json::makeNull();
  }
  throw HelperError("Unknown method " + method);
}

}  // namespace

int main(int argc, char** argv) {
  signal(SIGPIPE, SIG_IGN);

  LinuxCapabilities cap = detectCapabilities();
  LinuxDesktopController desktop(cap);

  for (int i = 1; i < argc; ++i) {
    if (std::strcmp(argv[i], "--self-test") == 0) {
      writeJsonLine(desktop.buildDoctorReport());
      return 0;
    }
  }

  LinuxViewerController viewer(cap);
  std::string line;
  while (std::getline(std::cin, line)) {
    std::string trimmed = trimAscii(line);
    if (trimmed.empty()) continue;
    JsonParser parser(trimmed);
    auto parsed = parser.parse();
    if (!parsed || !parsed->isObject()) continue;
    auto methodOpt = parsed->getString("method");
    if (!methodOpt) continue;
    if (*methodOpt == "helper.shutdown") break;
    const Json* id = parsed->get("id");
    if (!id) continue;
    const Json* params = parsed->get("params");
    Json emptyParams = Json::makeObject();
    try {
      Json res = dispatchMethod(*methodOpt, (params && params->isObject()) ? *params : emptyParams, desktop, viewer);
      sendResult(*id, res);
    } catch (const std::exception& e) {
      sendError(*id, e.what());
    }
  }

  viewer.shutdown();
  desktop.shutdown();
  return 0;
}
