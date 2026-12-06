#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX

#include <windows.h>
#include <dwmapi.h>
#include <objbase.h>
#include <oleauto.h>
#include <psapi.h>
#include <shellapi.h>
#include <shlwapi.h>
#include <uiautomation.h>
#include <gdiplus.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <sstream>
#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace {

// ---------------------------------------------------------------------------
// UTF-8 / UTF-16 conversion helpers
// ---------------------------------------------------------------------------

std::wstring utf8ToWide(const std::string& s) {
  if (s.empty()) return {};
  int len = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
  if (len <= 0) return {};
  std::wstring out(static_cast<size_t>(len), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), out.data(), len);
  return out;
}

std::string wideToUtf8(const std::wstring& w) {
  if (w.empty()) return {};
  int len = WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
  if (len <= 0) return {};
  std::string out(static_cast<size_t>(len), '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), out.data(), len, nullptr, nullptr);
  return out;
}

std::string bstrToUtf8(BSTR bstr) {
  if (!bstr) return {};
  UINT len = SysStringLen(bstr);
  if (len == 0) return {};
  return wideToUtf8(std::wstring(bstr, len));
}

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

// ---------------------------------------------------------------------------
// Data models matching ComputerUseDriver JSON-RPC contract
// ---------------------------------------------------------------------------

struct Bounds {
  double x = 0;
  double y = 0;
  double width = 0;
  double height = 0;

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
  DWORD pid = 0;
  std::string title;
  Bounds bounds;
  bool minimized = false;
  bool onScreen = false;

  Json toJson() const {
    Json o = Json::makeObject();
    o.objVal["windowId"] = Json::makeInt(windowId);
    o.objVal["appName"] = Json::makeString(appName);
    o.objVal["pid"] = Json::makeInt(static_cast<int64_t>(pid));
    o.objVal["title"] = Json::makeString(title);
    o.objVal["bounds"] = bounds.toJson();
    o.objVal["minimized"] = Json::makeBool(minimized);
    o.objVal["onScreen"] = Json::makeBool(onScreen);
    return o;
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
// GDI+ capture & PNG/JPEG encoding
// ---------------------------------------------------------------------------

class GdiPlusRuntime {
 public:
  GdiPlusRuntime() {
    Gdiplus::GdiplusStartupInput input;
    ready_ = (Gdiplus::GdiplusStartup(&token_, &input, nullptr) == Gdiplus::Ok);
  }
  ~GdiPlusRuntime() {
    if (ready_) Gdiplus::GdiplusShutdown(token_);
  }
  bool ready() const { return ready_; }

 private:
  ULONG_PTR token_ = 0;
  bool ready_ = false;
};

bool findEncoderClsid(const wchar_t* mimeType, CLSID* outClsid) {
  UINT num = 0;
  UINT size = 0;
  if (Gdiplus::GetImageEncodersSize(&num, &size) != Gdiplus::Ok || size == 0) return false;
  std::vector<uint8_t> buf(size);
  auto* info = reinterpret_cast<Gdiplus::ImageCodecInfo*>(buf.data());
  if (Gdiplus::GetImageEncoders(num, size, info) != Gdiplus::Ok) return false;
  for (UINT i = 0; i < num; ++i) {
    if (info[i].MimeType && std::wcscmp(info[i].MimeType, mimeType) == 0) {
      *outClsid = info[i].Clsid;
      return true;
    }
  }
  return false;
}

bool encodeBitmapToStream(Gdiplus::Bitmap& bmp, const wchar_t* mimeType, ULONG jpegQuality, std::vector<uint8_t>& outBytes) {
  CLSID clsid{};
  if (!findEncoderClsid(mimeType, &clsid)) return false;
  IStream* stream = nullptr;
  if (FAILED(CreateStreamOnHGlobal(nullptr, TRUE, &stream)) || !stream) return false;

  Gdiplus::Status st = Gdiplus::GenericError;
  if (std::wcscmp(mimeType, L"image/jpeg") == 0) {
    Gdiplus::EncoderParameters params{};
    params.Count = 1;
    params.Parameter[0].Guid = Gdiplus::EncoderQuality;
    params.Parameter[0].Type = Gdiplus::EncoderParameterValueTypeLong;
    params.Parameter[0].NumberOfValues = 1;
    params.Parameter[0].Value = &jpegQuality;
    st = bmp.Save(stream, &clsid, &params);
  } else {
    st = bmp.Save(stream, &clsid, nullptr);
  }

  bool ok = false;
  if (st == Gdiplus::Ok) {
    HGLOBAL hMem = nullptr;
    if (SUCCEEDED(GetHGlobalFromStream(stream, &hMem)) && hMem) {
      SIZE_T sz = GlobalSize(hMem);
      void* ptr = GlobalLock(hMem);
      if (ptr && sz > 0) {
        outBytes.assign(static_cast<uint8_t*>(ptr), static_cast<uint8_t*>(ptr) + sz);
        ok = true;
      }
      if (ptr) GlobalUnlock(hMem);
    }
  }
  stream->Release();
  return ok;
}

bool captureWindowHBitmap(HWND hwnd, HBITMAP& outBmp, int& outW, int& outH) {
  RECT rc{};
  if (!GetWindowRect(hwnd, &rc)) return false;
  int w = rc.right - rc.left;
  int h = rc.bottom - rc.top;
  if (w < 2 || h < 2) return false;

  HDC screenDc = GetDC(nullptr);
  if (!screenDc) return false;
  HDC memDc = CreateCompatibleDC(screenDc);
  if (!memDc) {
    ReleaseDC(nullptr, screenDc);
    return false;
  }
  HBITMAP bmp = CreateCompatibleBitmap(screenDc, w, h);
  if (!bmp) {
    DeleteDC(memDc);
    ReleaseDC(nullptr, screenDc);
    return false;
  }
  HGDIOBJ prev = SelectObject(memDc, bmp);

  // PW_RENDERFULLCONTENT (0x00000002) captures DirectComposition / Chromium / Electron windows cleanly.
  BOOL ok = PrintWindow(hwnd, memDc, 0x00000002);
  if (!ok) ok = PrintWindow(hwnd, memDc, 0);
  if (!ok) {
    HDC winDc = GetWindowDC(hwnd);
    if (winDc) {
      ok = BitBlt(memDc, 0, 0, w, h, winDc, 0, 0, SRCCOPY);
      ReleaseDC(hwnd, winDc);
    }
  }

  SelectObject(memDc, prev);
  DeleteDC(memDc);
  ReleaseDC(nullptr, screenDc);
  if (!ok) {
    DeleteObject(bmp);
    return false;
  }
  outBmp = bmp;
  outW = w;
  outH = h;
  return true;
}

Json captureWindowScreenshot(HWND hwnd, int maxEdge = 1280) {
  HBITMAP hbmp = nullptr;
  int srcW = 0;
  int srcH = 0;
  if (!captureWindowHBitmap(hwnd, hbmp, srcW, srcH)) {
    throw HelperError("Failed to capture window screenshot.");
  }

  std::unique_ptr<Gdiplus::Bitmap> srcBmp(Gdiplus::Bitmap::FromHBITMAP(hbmp, nullptr));
  DeleteObject(hbmp);
  if (!srcBmp || srcBmp->GetLastStatus() != Gdiplus::Ok) {
    throw HelperError("Failed to convert captured bitmap.");
  }

  double scale = std::min(1.0, static_cast<double>(maxEdge) / static_cast<double>(std::max(srcW, srcH)));
  int dstW = std::max(1, static_cast<int>(std::lround(srcW * scale)));
  int dstH = std::max(1, static_cast<int>(std::lround(srcH * scale)));

  Gdiplus::Bitmap* target = srcBmp.get();
  std::unique_ptr<Gdiplus::Bitmap> resized;
  if (dstW != srcW || dstH != srcH) {
    resized = std::make_unique<Gdiplus::Bitmap>(dstW, dstH, PixelFormat24bppRGB);
    Gdiplus::Graphics g(resized.get());
    g.SetInterpolationMode(Gdiplus::InterpolationModeHighQualityBicubic);
    g.DrawImage(srcBmp.get(), 0, 0, dstW, dstH);
    target = resized.get();
  }

  std::vector<uint8_t> bytes;
  std::string mediaType = "image/png";
  if (!encodeBitmapToStream(*target, L"image/png", 0, bytes) || bytes.size() > 4 * 1024 * 1024) {
    bytes.clear();
    mediaType = "image/jpeg";
    if (!encodeBitmapToStream(*target, L"image/jpeg", 78, bytes)) {
      throw HelperError("Failed to encode window screenshot.");
    }
  }

  Json out = Json::makeObject();
  out.objVal["mediaType"] = Json::makeString(mediaType);
  out.objVal["data"] = Json::makeString(base64Encode(bytes.data(), bytes.size()));
  return out;
}

// ---------------------------------------------------------------------------
// Live Viewer Window (dedicated Win32 UI thread)
// ---------------------------------------------------------------------------

struct ViewerSessionState {
  std::string sessionKey;
  std::string label;
  std::string appName;
  int64_t windowId = 0;
  std::string windowTitle;
  std::string state = "active";
  double winWidth = 0;
  double winHeight = 0;
  bool hasCursor = false;
  double cursorX = 0;
  double cursorY = 0;
};

struct ViewerPreviewState {
  std::string sessionKey;
  std::string label;
  std::string appName;
  int64_t windowId = 0;
  std::string summary;
  bool hasRect = false;
  double x = 0;
  double y = 0;
  double width = 0;
  double height = 0;
  bool highRisk = false;
};

class ViewerWindowController {
 public:
  static constexpr int kBtnTakeover = 1001;
  static constexpr int kBtnResume = 1002;
  static constexpr int kBtnStopAll = 1003;
  static constexpr UINT_PTR kRefreshTimerId = 2001;
  static constexpr UINT kMsgOpen = WM_APP + 1;
  static constexpr UINT kMsgClose = WM_APP + 2;
  static constexpr UINT kMsgRefresh = WM_APP + 3;
  static constexpr UINT kMsgShutdown = WM_APP + 4;

  ViewerWindowController() = default;
  ~ViewerWindowController() { shutdown(); }

  HWND viewerHwnd() const { return hwnd_.load(); }

  void openWindow() {
    ensureThread();
    PostThreadMessageW(threadId_.load(), kMsgOpen, 0, 0);
  }

  void closeWindow() {
    if (!threadStarted_.load()) return;
    PostThreadMessageW(threadId_.load(), kMsgClose, 0, 0);
  }

  void shutdown() {
    if (!threadStarted_.exchange(false)) return;
    DWORD tid = threadId_.load();
    if (tid != 0) PostThreadMessageW(tid, kMsgShutdown, 0, 0);
    if (thread_.joinable()) thread_.join();
  }

  void upsertSession(const ViewerSessionState& st) {
    {
      std::lock_guard<std::mutex> lock(mu_);
      sessions_[st.sessionKey] = st;
      activeKey_ = st.sessionKey;
    }
    requestRefresh();
  }

  void updateCursor(const std::string& sessionKey, double x, double y, int64_t windowId, double winW, double winH) {
    {
      std::lock_guard<std::mutex> lock(mu_);
      auto& st = sessions_[sessionKey];
      st.sessionKey = sessionKey;
      if (windowId != 0) st.windowId = windowId;
      if (winW > 0 && winH > 0) {
        st.winWidth = winW;
        st.winHeight = winH;
      }
      st.hasCursor = true;
      st.cursorX = x;
      st.cursorY = y;
      activeKey_ = sessionKey;
    }
    requestRefresh();
  }

  void setPreview(const ViewerPreviewState& p) {
    {
      std::lock_guard<std::mutex> lock(mu_);
      previews_[p.sessionKey] = p;
      activeKey_ = p.sessionKey;
    }
    requestRefresh();
  }

  void clearPreview(const std::string& sessionKey) {
    {
      std::lock_guard<std::mutex> lock(mu_);
      previews_.erase(sessionKey);
    }
    requestRefresh();
  }

 private:
  std::mutex mu_;
  std::map<std::string, ViewerSessionState> sessions_;
  std::map<std::string, ViewerPreviewState> previews_;
  std::string activeKey_;
  std::atomic<bool> threadStarted_{false};
  std::atomic<DWORD> threadId_{0};
  std::atomic<HWND> hwnd_{nullptr};
  std::thread thread_;

  void requestRefresh() {
    HWND h = hwnd_.load();
    if (h) PostMessageW(h, kMsgRefresh, 0, 0);
  }

  void ensureThread() {
    if (threadStarted_.exchange(true)) return;
    HANDLE ready = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    thread_ = std::thread([this, ready]() { uiLoop(ready); });
    if (ready) {
      WaitForSingleObject(ready, 3000);
      CloseHandle(ready);
    }
  }

  void uiLoop(HANDLE readyEvent) {
    threadId_.store(GetCurrentThreadId());
    MSG dummy{};
    PeekMessageW(&dummy, nullptr, WM_USER, WM_USER, PM_NOREMOVE);

    HBRUSH classBrush = CreateSolidBrush(RGB(20, 22, 26));
    WNDCLASSEXW wc{};
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = &ViewerWindowController::wndProc;
    wc.hInstance = GetModuleHandleW(nullptr);
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hbrBackground = classBrush;
    wc.lpszClassName = L"MomongaComputerUseViewer";
    RegisterClassExW(&wc);

    if (readyEvent) SetEvent(readyEvent);

    MSG msg{};
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
      if (msg.hwnd == nullptr) {
        if (msg.message == kMsgOpen) {
          ensureWindowCreated();
        } else if (msg.message == kMsgClose) {
          HWND h = hwnd_.load();
          if (h) ShowWindow(h, SW_HIDE);
        } else if (msg.message == kMsgShutdown) {
          HWND h = hwnd_.exchange(nullptr);
          if (h) DestroyWindow(h);
          PostQuitMessage(0);
          continue;
        }
      }
      TranslateMessage(&msg);
      DispatchMessageW(&msg);
    }

    UnregisterClassW(L"MomongaComputerUseViewer", wc.hInstance);
    if (classBrush) DeleteObject(classBrush);
  }

  void ensureWindowCreated() {
    HWND h = hwnd_.load();
    if (!h) {
      h = CreateWindowExW(
          WS_EX_TOPMOST,
          L"MomongaComputerUseViewer",
          L"Momonga Computer Use — Live Viewer",
          WS_OVERLAPPEDWINDOW,
          CW_USEDEFAULT,
          CW_USEDEFAULT,
          900,
          640,
          nullptr,
          nullptr,
          GetModuleHandleW(nullptr),
          this);
      if (!h) return;
      hwnd_.store(h);
      CreateWindowExW(0, L"BUTTON", L"Take control", WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, 12, 8, 120, 28, h, reinterpret_cast<HMENU>(static_cast<intptr_t>(kBtnTakeover)), GetModuleHandleW(nullptr), nullptr);
      CreateWindowExW(0, L"BUTTON", L"Resume", WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, 140, 8, 100, 28, h, reinterpret_cast<HMENU>(static_cast<intptr_t>(kBtnResume)), GetModuleHandleW(nullptr), nullptr);
      CreateWindowExW(0, L"BUTTON", L"Stop all (Esc)", WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, 248, 8, 130, 28, h, reinterpret_cast<HMENU>(static_cast<intptr_t>(kBtnStopAll)), GetModuleHandleW(nullptr), nullptr);
      SetTimer(h, kRefreshTimerId, 330, nullptr);
    }
    ShowWindow(h, SW_SHOWNOACTIVATE);
    InvalidateRect(h, nullptr, FALSE);
  }

  void paintWindow(HWND h) {
    PAINTSTRUCT ps{};
    HDC dc = BeginPaint(h, &ps);
    RECT client{};
    GetClientRect(h, &client);

    HBRUSH bg = CreateSolidBrush(RGB(20, 22, 26));
    FillRect(dc, &client, bg);
    DeleteObject(bg);

    ViewerSessionState active;
    bool hasSession = false;
    ViewerPreviewState preview;
    bool hasPreview = false;
    {
      std::lock_guard<std::mutex> lock(mu_);
      if (!activeKey_.empty()) {
        auto it = sessions_.find(activeKey_);
        if (it != sessions_.end()) {
          active = it->second;
          hasSession = true;
        }
        auto pit = previews_.find(activeKey_);
        if (pit != previews_.end()) {
          preview = pit->second;
          hasPreview = true;
        }
      }
    }

    SetBkMode(dc, TRANSPARENT);
    SetTextColor(dc, RGB(230, 235, 242));
    RECT headerRc = {390, 12, client.right - 12, 38};
    std::wstring headerText = hasSession
        ? utf8ToWide(active.appName + (active.windowTitle.empty() ? "" : " — " + active.windowTitle) + " [" + active.state + "]")
        : L"No active Computer Use session";
    DrawTextW(dc, headerText.c_str(), static_cast<int>(headerText.size()), &headerRc, DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS);

    int canvasTop = 44;
    int canvasW = std::max(1, static_cast<int>(client.right - client.left) - 24);
    int canvasH = std::max(1, static_cast<int>(client.bottom - client.top) - canvasTop - 16);

    if (hasSession && active.windowId != 0) {
      HWND targetHwnd = reinterpret_cast<HWND>(static_cast<intptr_t>(active.windowId));
      HBITMAP shot = nullptr;
      int sw = 0;
      int sh = 0;
      if (IsWindow(targetHwnd) && !IsIconic(targetHwnd) && captureWindowHBitmap(targetHwnd, shot, sw, sh)) {
        double scale = std::min(static_cast<double>(canvasW) / sw, static_cast<double>(canvasH) / sh);
        int dw = std::max(1, static_cast<int>(std::lround(sw * scale)));
        int dh = std::max(1, static_cast<int>(std::lround(sh * scale)));
        int dx = 12 + (canvasW - dw) / 2;
        int dy = canvasTop + (canvasH - dh) / 2;

        HDC srcDc = CreateCompatibleDC(dc);
        HGDIOBJ old = SelectObject(srcDc, shot);
        SetStretchBltMode(dc, HALFTONE);
        StretchBlt(dc, dx, dy, dw, dh, srcDc, 0, 0, sw, sh, SRCCOPY);
        SelectObject(srcDc, old);
        DeleteDC(srcDc);
        DeleteObject(shot);

        if (active.hasCursor && sw > 0 && sh > 0) {
          int cx = dx + static_cast<int>(std::lround(active.cursorX * scale));
          int cy = dy + static_cast<int>(std::lround(active.cursorY * scale));
          HPEN pen = CreatePen(PS_SOLID, 2, RGB(59, 130, 246));
          HGDIOBJ oldPen = SelectObject(dc, pen);
          HGDIOBJ oldBrush = SelectObject(dc, GetStockObject(NULL_BRUSH));
          Ellipse(dc, cx - 8, cy - 8, cx + 8, cy + 8);
          SelectObject(dc, oldBrush);
          SelectObject(dc, oldPen);
          DeleteObject(pen);
        }

        if (hasPreview && preview.hasRect && sw > 0 && sh > 0) {
          int rx = dx + static_cast<int>(std::lround(preview.x * scale));
          int ry = dy + static_cast<int>(std::lround(preview.y * scale));
          int rw = std::max(12, static_cast<int>(std::lround(preview.width * scale)));
          int rh = std::max(12, static_cast<int>(std::lround(preview.height * scale)));
          HPEN pen = CreatePen(PS_SOLID, 3, preview.highRisk ? RGB(239, 68, 68) : RGB(59, 130, 246));
          HGDIOBJ oldPen = SelectObject(dc, pen);
          HGDIOBJ oldBrush = SelectObject(dc, GetStockObject(NULL_BRUSH));
          Rectangle(dc, rx, ry, rx + rw, ry + rh);
          SelectObject(dc, oldBrush);
          SelectObject(dc, oldPen);
          DeleteObject(pen);
        }
      }
    }

    if (hasPreview && !preview.summary.empty()) {
      RECT bannerRc = {12, client.bottom - 34, client.right - 12, client.bottom - 8};
      HBRUSH b = CreateSolidBrush(preview.highRisk ? RGB(127, 29, 29) : RGB(30, 58, 138));
      FillRect(dc, &bannerRc, b);
      DeleteObject(b);
      std::wstring sum = utf8ToWide(preview.summary);
      DrawTextW(dc, sum.c_str(), static_cast<int>(sum.size()), &bannerRc, DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS);
    }

    EndPaint(h, &ps);
  }

  std::string currentSessionKey() {
    std::lock_guard<std::mutex> lock(mu_);
    return activeKey_;
  }

  static LRESULT CALLBACK wndProc(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
    ViewerWindowController* self = reinterpret_cast<ViewerWindowController*>(GetWindowLongPtrW(h, GWLP_USERDATA));
    if (msg == WM_NCCREATE) {
      auto* cs = reinterpret_cast<CREATESTRUCTW*>(lp);
      self = static_cast<ViewerWindowController*>(cs->lpCreateParams);
      SetWindowLongPtrW(h, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(self));
      return DefWindowProcW(h, msg, wp, lp);
    }
    if (!self) return DefWindowProcW(h, msg, wp, lp);

    switch (msg) {
      case WM_COMMAND: {
        int id = LOWORD(wp);
        Json params = Json::makeObject();
        std::string key = self->currentSessionKey();
        if (!key.empty()) params.objVal["sessionKey"] = Json::makeString(key);
        if (id == kBtnTakeover) sendNotification("viewer.takeover", params);
        else if (id == kBtnResume) sendNotification("viewer.resume", params);
        else if (id == kBtnStopAll) sendNotification("viewer.stopAll", Json::makeObject());
        return 0;
      }
      case WM_KEYDOWN:
        if (wp == VK_ESCAPE) {
          sendNotification("viewer.stopAll", Json::makeObject());
          return 0;
        }
        break;
      case WM_TIMER:
      case kMsgRefresh:
        if (IsWindowVisible(h)) InvalidateRect(h, nullptr, FALSE);
        return 0;
      case WM_PAINT:
        self->paintWindow(h);
        return 0;
      case WM_CLOSE:
        ShowWindow(h, SW_HIDE);
        sendNotification("viewer.closed", Json::makeObject());
        return 0;
      case WM_DESTROY:
        KillTimer(h, kRefreshTimerId);
        return 0;
      default:
        break;
    }
    return DefWindowProcW(h, msg, wp, lp);
  }
};

// ---------------------------------------------------------------------------
// Win32 + UI Automation Controller
// ---------------------------------------------------------------------------

std::string processAppName(DWORD pid) {
  HANDLE proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!proc) return "Unknown";
  wchar_t pathBuf[MAX_PATH * 2];
  DWORD size = static_cast<DWORD>(std::size(pathBuf));
  std::wstring name;
  if (QueryFullProcessImageNameW(proc, 0, pathBuf, &size) && size > 0) {
    const wchar_t* file = PathFindFileNameW(pathBuf);
    if (file) {
      name = file;
      if (name.size() > 4 && _wcsicmp(name.c_str() + name.size() - 4, L".exe") == 0) {
        name.resize(name.size() - 4);
      }
    }
  }
  CloseHandle(proc);
  return name.empty() ? "Unknown" : wideToUtf8(name);
}

Bounds windowBoundsOf(HWND hwnd) {
  RECT rc{};
  if (FAILED(DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &rc, sizeof(rc)))) {
    GetWindowRect(hwnd, &rc);
  }
  Bounds b;
  b.x = static_cast<double>(rc.left);
  b.y = static_cast<double>(rc.top);
  b.width = static_cast<double>(rc.right - rc.left);
  b.height = static_cast<double>(rc.bottom - rc.top);
  return b;
}

std::string controlTypeName(CONTROLTYPEID id) {
  switch (id) {
    case UIA_ButtonControlTypeId: return "Button";
    case UIA_CheckBoxControlTypeId: return "CheckBox";
    case UIA_ComboBoxControlTypeId: return "ComboBox";
    case UIA_DocumentControlTypeId: return "Document";
    case UIA_EditControlTypeId: return "Edit";
    case UIA_GroupControlTypeId: return "Group";
    case UIA_HyperlinkControlTypeId: return "Hyperlink";
    case UIA_ImageControlTypeId: return "Image";
    case UIA_ListControlTypeId: return "List";
    case UIA_ListItemControlTypeId: return "ListItem";
    case UIA_MenuControlTypeId: return "Menu";
    case UIA_MenuBarControlTypeId: return "MenuBar";
    case UIA_MenuItemControlTypeId: return "MenuItem";
    case UIA_PaneControlTypeId: return "Pane";
    case UIA_RadioButtonControlTypeId: return "RadioButton";
    case UIA_ScrollBarControlTypeId: return "ScrollBar";
    case UIA_SliderControlTypeId: return "Slider";
    case UIA_TabControlTypeId: return "Tab";
    case UIA_TabItemControlTypeId: return "TabItem";
    case UIA_TableControlTypeId: return "Table";
    case UIA_TextControlTypeId: return "Text";
    case UIA_ToolBarControlTypeId: return "ToolBar";
    case UIA_TreeControlTypeId: return "Tree";
    case UIA_TreeItemControlTypeId: return "TreeItem";
    case UIA_WindowControlTypeId: return "Window";
    default: return "Control";
  }
}

class WindowsAutomationController {
 public:
  static constexpr int kMaxAxNodes = 250;

  WindowsAutomationController() {
    HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    comOwned_ = SUCCEEDED(hr);
    if (SUCCEEDED(hr) || hr == RPC_E_CHANGED_MODE) {
      hr = CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER, IID_IUIAutomation, reinterpret_cast<void**>(&uia_));
      if (SUCCEEDED(hr) && uia_) {
        uia_->get_ControlViewWalker(&walker_);
      }
    }
  }

  ~WindowsAutomationController() {
    if (walker_) walker_->Release();
    if (uia_) uia_->Release();
    if (comOwned_) CoUninitialize();
  }

  bool isAccessibilityReady() const { return uia_ != nullptr && walker_ != nullptr; }

  std::vector<WindowInfo> listWindows(HWND excludeViewer) const {
    struct EnumCtx {
      std::vector<WindowInfo> out;
      HWND exclude;
    } ctx{{}, excludeViewer};

    EnumWindows(
        [](HWND hwnd, LPARAM lp) -> BOOL {
          auto* c = reinterpret_cast<EnumCtx*>(lp);
          if (hwnd == c->exclude) return TRUE;
          if (!IsWindowVisible(hwnd)) return TRUE;
          LONG_PTR exStyle = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
          if (exStyle & WS_EX_TOOLWINDOW) return TRUE;
          BOOL cloaked = FALSE;
          if (SUCCEEDED(DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) && cloaked) return TRUE;

          Bounds b = windowBoundsOf(hwnd);
          bool minimized = IsIconic(hwnd) != FALSE;
          if (!minimized && (b.width < 2 || b.height < 2)) return TRUE;

          int titleLen = GetWindowTextLengthW(hwnd);
          std::wstring titleW(static_cast<size_t>(std::max(0, titleLen)), L'\0');
          if (titleLen > 0) GetWindowTextW(hwnd, titleW.data(), titleLen + 1);
          std::string title = wideToUtf8(titleW);
          if (title.empty()) return TRUE;

          DWORD pid = 0;
          GetWindowThreadProcessId(hwnd, &pid);
          if (pid == 0) return TRUE;

          WindowInfo info;
          info.windowId = static_cast<int64_t>(reinterpret_cast<intptr_t>(hwnd));
          info.appName = processAppName(pid);
          info.pid = pid;
          info.title = std::move(title);
          info.bounds = b;
          info.minimized = minimized;
          info.onScreen = !minimized;
          c->out.push_back(std::move(info));
          return TRUE;
        },
        reinterpret_cast<LPARAM>(&ctx));

    return ctx.out;
  }

  WindowInfo resolveWindow(std::optional<int64_t> windowId, std::optional<std::string> appName, HWND excludeViewer) const {
    auto windows = listWindows(excludeViewer);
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

  std::pair<WindowInfo, Json> inspectWindow(std::optional<int64_t> windowId, std::optional<std::string> appName, int maxDepth, HWND excludeViewer) {
    if (!isAccessibilityReady()) {
      throw HelperError("Windows UI Automation is unavailable.");
    }
    WindowInfo win = resolveWindow(windowId, appName, excludeViewer);
    HWND hwnd = reinterpret_cast<HWND>(static_cast<intptr_t>(win.windowId));
    IUIAutomationElement* root = nullptr;
    if (FAILED(uia_->ElementFromHandle(hwnd, &root)) || !root) {
      throw HelperError("Application " + win.appName + " exposed no UI Automation root element.");
    }
    int visited = 0;
    Json tree = buildAxChildren(root, "", 0, std::max(1, std::min(maxDepth, 8)), visited);
    root->Release();
    return {win, std::move(tree)};
  }

  void focusWindow(int64_t windowId, HWND excludeViewer) const {
    WindowInfo win = resolveWindow(windowId, std::nullopt, excludeViewer);
    activateWindow(reinterpret_cast<HWND>(static_cast<intptr_t>(win.windowId)));
  }

  Json performAct(const Json& input, HWND excludeViewer) {
    if (!isAccessibilityReady()) {
      throw HelperError("Windows UI Automation is unavailable.");
    }
    auto actionOpt = input.getString("action");
    if (!actionOpt.has_value()) throw HelperError("Missing action parameter.");
    const std::string& action = *actionOpt;

    if (action == "launch_app") {
      return launchApp(input.getString("appName"), input.getString("bundleId"), excludeViewer);
    }

    WindowInfo win = resolveWindow(input.getInt("windowId"), input.getString("appName"), excludeViewer);
    HWND hwnd = reinterpret_cast<HWND>(static_cast<intptr_t>(win.windowId));

    if (action == "ax_press") {
      auto pathOpt = input.getString("elementPath");
      if (!pathOpt.has_value()) throw HelperError("ax_press requires elementPath.");
      IUIAutomationElement* el = resolveAxElement(hwnd, *pathOpt);
      Bounds frame = readBounds(el);
      bool ok = invokeElement(el);
      el->Release();
      if (!ok) throw HelperError("UI Automation invoke failed on " + *pathOpt + " in " + win.appName + ".");
      return makeActResult("Pressed element " + *pathOpt, win, false, centerCursor(frame, win.bounds));
    }

    if (action == "ax_set_value") {
      auto pathOpt = input.getString("elementPath");
      auto valOpt = input.getString("value");
      if (!pathOpt.has_value() || !valOpt.has_value()) throw HelperError("ax_set_value requires elementPath and value.");
      IUIAutomationElement* el = resolveAxElement(hwnd, *pathOpt);
      Bounds frame = readBounds(el);
      IUIAutomationValuePattern* vp = nullptr;
      bool ok = false;
      if (SUCCEEDED(el->GetCurrentPatternAs(UIA_ValuePatternId, IID_IUIAutomationValuePattern, reinterpret_cast<void**>(&vp))) && vp) {
        std::wstring wval = utf8ToWide(*valOpt);
        BSTR bstr = SysAllocStringLen(wval.data(), static_cast<UINT>(wval.size()));
        ok = SUCCEEDED(vp->SetValue(bstr));
        SysFreeString(bstr);
        vp->Release();
      }
      el->Release();
      if (!ok) throw HelperError("UI Automation SetValue failed on " + *pathOpt + " in " + win.appName + ".");
      return makeActResult("Set value on " + *pathOpt, win, false, centerCursor(frame, win.bounds));
    }

    if (action == "ax_menu") {
      const Json* menuArr = input.get("menuPath");
      if (!menuArr || !menuArr->isArray() || menuArr->arrVal.empty()) {
        throw HelperError("ax_menu requires a non-empty menuPath.");
      }
      std::vector<std::string> path;
      for (const auto& item : menuArr->arrVal) {
        if (!item.isString()) throw HelperError("ax_menu menuPath entries must be strings.");
        path.push_back(item.strVal);
      }
      performMenuAction(hwnd, path);
      std::string joined;
      for (size_t i = 0; i < path.size(); ++i) {
        if (i > 0) joined += " > ";
        joined += path[i];
      }
      return makeActResult("Triggered menu " + joined, win, false, std::nullopt);
    }

    if (action == "click" || action == "double_click" || action == "right_click") {
      auto xOpt = input.getNumber("x");
      auto yOpt = input.getNumber("y");
      if (!xOpt.has_value() || !yOpt.has_value()) throw HelperError(action + " requires x and y coordinates.");
      activateWindow(hwnd);
      double sx = win.bounds.x + *xOpt;
      double sy = win.bounds.y + *yOpt;
      int clicks = (action == "double_click") ? 2 : 1;
      bool right = (action == "right_click");
      sendMouseClick(sx, sy, right, clicks);
      return makeActResult(action + " at (" + std::to_string(static_cast<int>(*xOpt)) + ", " + std::to_string(static_cast<int>(*yOpt)) + ")", win, true, std::make_pair(*xOpt, *yOpt));
    }

    if (action == "drag") {
      auto xOpt = input.getNumber("x");
      auto yOpt = input.getNumber("y");
      auto txOpt = input.getNumber("toX");
      auto tyOpt = input.getNumber("toY");
      if (!xOpt || !yOpt || !txOpt || !tyOpt) throw HelperError("drag requires x, y, toX, and toY.");
      activateWindow(hwnd);
      sendMouseDrag(win.bounds.x + *xOpt, win.bounds.y + *yOpt, win.bounds.x + *txOpt, win.bounds.y + *tyOpt);
      return makeActResult("Dragged from (" + std::to_string(static_cast<int>(*xOpt)) + ", " + std::to_string(static_cast<int>(*yOpt)) + ") to (" + std::to_string(static_cast<int>(*txOpt)) + ", " + std::to_string(static_cast<int>(*tyOpt)) + ")", win, true, std::make_pair(*txOpt, *tyOpt));
    }

    if (action == "type") {
      auto textOpt = input.getString("text");
      if (!textOpt.has_value()) throw HelperError("type requires text.");
      activateWindow(hwnd);
      sendUnicodeText(*textOpt);
      return makeActResult("Typed " + std::to_string(textOpt->size()) + " byte(s)", win, true, std::nullopt);
    }

    if (action == "key") {
      auto keyOpt = input.getString("key");
      if (!keyOpt.has_value()) throw HelperError("key requires key name.");
      std::vector<std::string> mods;
      if (const Json* m = input.get("modifiers"); m && m->isArray()) {
        for (const auto& entry : m->arrVal) {
          if (entry.isString()) mods.push_back(entry.strVal);
        }
      }
      activateWindow(hwnd);
      sendKey(*keyOpt, mods);
      std::string label = *keyOpt;
      if (!mods.empty()) {
        std::string prefix;
        for (size_t i = 0; i < mods.size(); ++i) {
          if (i > 0) prefix += "+";
          prefix += mods[i];
        }
        label = prefix + "+" + *keyOpt;
      }
      return makeActResult("Pressed key " + label, win, true, std::nullopt);
    }

    if (action == "scroll") {
      int dx = static_cast<int>(input.getNumber("deltaX").value_or(0.0));
      int dy = static_cast<int>(input.getNumber("deltaY").value_or(-3.0));
      activateWindow(hwnd);
      if (auto xOpt = input.getNumber("x"), yOpt = input.getNumber("y"); xOpt && yOpt) {
        sendMouseMove(win.bounds.x + *xOpt, win.bounds.y + *yOpt);
      }
      sendScroll(dx, dy);
      return makeActResult("Scrolled (dx=" + std::to_string(dx) + ", dy=" + std::to_string(dy) + ")", win, true, std::nullopt);
    }

    throw HelperError("Unsupported action \"" + action + "\".");
  }

 private:
  bool comOwned_ = false;
  IUIAutomation* uia_ = nullptr;
  IUIAutomationTreeWalker* walker_ = nullptr;

  static void activateWindow(HWND hwnd) {
    if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
    SetForegroundWindow(hwnd);
    BringWindowToTop(hwnd);
    Sleep(80);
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

  static std::optional<std::pair<double, double>> centerCursor(const Bounds& frame, const Bounds& winBounds) {
    if (frame.width <= 0 || frame.height <= 0) return std::nullopt;
    return std::make_pair((frame.x + frame.width / 2.0) - winBounds.x, (frame.y + frame.height / 2.0) - winBounds.y);
  }

  static Bounds readBounds(IUIAutomationElement* el) {
    RECT rc{};
    if (SUCCEEDED(el->get_CurrentBoundingRectangle(&rc))) {
      Bounds b;
      b.x = static_cast<double>(rc.left);
      b.y = static_cast<double>(rc.top);
      b.width = static_cast<double>(rc.right - rc.left);
      b.height = static_cast<double>(rc.bottom - rc.top);
      return b;
    }
    return {};
  }

  static std::vector<std::string> supportedActionsOf(IUIAutomationElement* el) {
    std::vector<std::string> actions;
    IUnknown* pat = nullptr;
    if (SUCCEEDED(el->GetCurrentPattern(UIA_InvokePatternId, &pat)) && pat) {
      actions.push_back("Invoke");
      pat->Release();
      pat = nullptr;
    }
    if (SUCCEEDED(el->GetCurrentPattern(UIA_ValuePatternId, &pat)) && pat) {
      actions.push_back("SetValue");
      pat->Release();
      pat = nullptr;
    }
    if (SUCCEEDED(el->GetCurrentPattern(UIA_TogglePatternId, &pat)) && pat) {
      actions.push_back("Toggle");
      pat->Release();
      pat = nullptr;
    }
    if (SUCCEEDED(el->GetCurrentPattern(UIA_ExpandCollapsePatternId, &pat)) && pat) {
      actions.push_back("ExpandCollapse");
      pat->Release();
      pat = nullptr;
    }
    if (SUCCEEDED(el->GetCurrentPattern(UIA_SelectionItemPatternId, &pat)) && pat) {
      actions.push_back("Select");
      pat->Release();
      pat = nullptr;
    }
    return actions;
  }

  static bool invokeElement(IUIAutomationElement* el) {
    IUIAutomationInvokePattern* inv = nullptr;
    if (SUCCEEDED(el->GetCurrentPatternAs(UIA_InvokePatternId, IID_IUIAutomationInvokePattern, reinterpret_cast<void**>(&inv))) && inv) {
      HRESULT hr = inv->Invoke();
      inv->Release();
      if (SUCCEEDED(hr)) return true;
    }
    IUIAutomationTogglePattern* tog = nullptr;
    if (SUCCEEDED(el->GetCurrentPatternAs(UIA_TogglePatternId, IID_IUIAutomationTogglePattern, reinterpret_cast<void**>(&tog))) && tog) {
      HRESULT hr = tog->Toggle();
      tog->Release();
      if (SUCCEEDED(hr)) return true;
    }
    IUIAutomationExpandCollapsePattern* exp = nullptr;
    if (SUCCEEDED(el->GetCurrentPatternAs(UIA_ExpandCollapsePatternId, IID_IUIAutomationExpandCollapsePattern, reinterpret_cast<void**>(&exp))) && exp) {
      ExpandCollapseState state = ExpandCollapseState_Collapsed;
      exp->get_CurrentExpandCollapseState(&state);
      HRESULT hr = (state == ExpandCollapseState_Expanded) ? exp->Collapse() : exp->Expand();
      exp->Release();
      if (SUCCEEDED(hr)) return true;
    }
    IUIAutomationSelectionItemPattern* sel = nullptr;
    if (SUCCEEDED(el->GetCurrentPatternAs(UIA_SelectionItemPatternId, IID_IUIAutomationSelectionItemPattern, reinterpret_cast<void**>(&sel))) && sel) {
      HRESULT hr = sel->Select();
      sel->Release();
      if (SUCCEEDED(hr)) return true;
    }
    return false;
  }

  Json buildAxChildren(IUIAutomationElement* parent, const std::string& prefix, int depth, int maxDepth, int& visited) {
    Json arr = Json::makeArray();
    if (depth >= maxDepth || visited >= kMaxAxNodes) return arr;

    IUIAutomationElement* child = nullptr;
    if (FAILED(walker_->GetFirstChildElement(parent, &child)) || !child) return arr;

    int index = 0;
    while (child && visited < kMaxAxNodes) {
      ++visited;
      std::string nodePath = prefix.empty() ? std::to_string(index) : (prefix + "/" + std::to_string(index));

      CONTROLTYPEID ctype = 0;
      child->get_CurrentControlType(&ctype);
      BSTR nameB = nullptr;
      child->get_CurrentName(&nameB);
      std::string title = bstrToUtf8(nameB);
      if (nameB) SysFreeString(nameB);

      BSTR helpB = nullptr;
      child->get_CurrentHelpText(&helpB);
      std::string label = bstrToUtf8(helpB);
      if (helpB) SysFreeString(helpB);
      if (label.empty()) {
        BSTR autoIdB = nullptr;
        child->get_CurrentAutomationId(&autoIdB);
        label = bstrToUtf8(autoIdB);
        if (autoIdB) SysFreeString(autoIdB);
      }

      std::string valStr;
      IUIAutomationValuePattern* vp = nullptr;
      if (SUCCEEDED(child->GetCurrentPatternAs(UIA_ValuePatternId, IID_IUIAutomationValuePattern, reinterpret_cast<void**>(&vp))) && vp) {
        BSTR vB = nullptr;
        if (SUCCEEDED(vp->get_CurrentValue(&vB)) && vB) {
          valStr = bstrToUtf8(vB);
          if (valStr.size() > 200) valStr.resize(200);
          SysFreeString(vB);
        }
        vp->Release();
      }

      BOOL enabled = TRUE;
      child->get_CurrentIsEnabled(&enabled);
      BOOL focused = FALSE;
      child->get_CurrentHasKeyboardFocus(&focused);
      Bounds frame = readBounds(child);

      Json node = Json::makeObject();
      node.objVal["path"] = Json::makeString(nodePath);
      node.objVal["role"] = Json::makeString(controlTypeName(ctype));
      if (!title.empty()) node.objVal["title"] = Json::makeString(title);
      if (!label.empty()) node.objVal["label"] = Json::makeString(label);
      if (!valStr.empty()) node.objVal["value"] = Json::makeString(valStr);
      node.objVal["enabled"] = Json::makeBool(enabled != FALSE);
      node.objVal["focused"] = Json::makeBool(focused != FALSE);
      if (frame.width > 0 && frame.height > 0) node.objVal["frame"] = frame.toJson();

      Json actionsArr = Json::makeArray();
      for (const auto& act : supportedActionsOf(child)) actionsArr.arrVal.push_back(Json::makeString(act));
      node.objVal["actions"] = std::move(actionsArr);

      Json nested = buildAxChildren(child, nodePath, depth + 1, maxDepth, visited);
      if (!nested.arrVal.empty()) node.objVal["children"] = std::move(nested);

      arr.arrVal.push_back(std::move(node));

      IUIAutomationElement* next = nullptr;
      walker_->GetNextSiblingElement(child, &next);
      child->Release();
      child = next;
      ++index;
    }
    if (child) child->Release();
    return arr;
  }

  IUIAutomationElement* resolveAxElement(HWND hwnd, const std::string& path) {
    std::vector<int> segments;
    std::stringstream ss(path);
    std::string part;
    while (std::getline(ss, part, '/')) {
      if (part.empty()) continue;
      char* endPtr = nullptr;
      long idx = std::strtol(part.c_str(), &endPtr, 10);
      if (endPtr != part.c_str() + part.size() || idx < 0) {
        throw HelperError("Invalid accessibility element path: " + path);
      }
      segments.push_back(static_cast<int>(idx));
    }
    if (segments.empty()) throw HelperError("Invalid accessibility element path: " + path);

    IUIAutomationElement* current = nullptr;
    if (FAILED(uia_->ElementFromHandle(hwnd, &current)) || !current) {
      throw HelperError("Window exposed no UI Automation root element.");
    }

    for (int targetIdx : segments) {
      IUIAutomationElement* child = nullptr;
      if (FAILED(walker_->GetFirstChildElement(current, &child)) || !child) {
        current->Release();
        throw HelperError("Accessibility element " + path + " no longer exists in the window.");
      }
      int idx = 0;
      while (child && idx < targetIdx) {
        IUIAutomationElement* next = nullptr;
        walker_->GetNextSiblingElement(child, &next);
        child->Release();
        child = next;
        ++idx;
      }
      current->Release();
      if (!child) throw HelperError("Accessibility element " + path + " no longer exists in the window.");
      current = child;
    }
    return current;
  }

  void performMenuAction(HWND hwnd, const std::vector<std::string>& menuPath) {
    IUIAutomationElement* root = nullptr;
    if (FAILED(uia_->ElementFromHandle(hwnd, &root)) || !root) {
      throw HelperError("Window exposed no UI Automation root element.");
    }
    VARIANT varType{};
    varType.vt = VT_I4;
    varType.lVal = UIA_MenuBarControlTypeId;
    IUIAutomationCondition* cond = nullptr;
    uia_->CreatePropertyCondition(UIA_ControlTypePropertyId, varType, &cond);
    IUIAutomationElement* container = nullptr;
    if (cond) {
      root->FindFirst(TreeScope_Descendants, cond, &container);
      cond->Release();
    }
    root->Release();
    if (!container) throw HelperError("Application menu bar is unavailable.");

    for (size_t step = 0; step < menuPath.size(); ++step) {
      const std::string needle = toLowerAscii(menuPath[step]);
      IUIAutomationElement* child = nullptr;
      walker_->GetFirstChildElement(container, &child);
      IUIAutomationElement* matched = nullptr;
      while (child) {
        BSTR nameB = nullptr;
        child->get_CurrentName(&nameB);
        std::string name = toLowerAscii(bstrToUtf8(nameB));
        if (nameB) SysFreeString(nameB);
        if (name == needle) {
          matched = child;
          break;
        }
        IUIAutomationElement* next = nullptr;
        walker_->GetNextSiblingElement(child, &next);
        child->Release();
        child = next;
      }
      container->Release();
      if (!matched) throw HelperError("Menu item \"" + menuPath[step] + "\" was not found.");

      if (step + 1 == menuPath.size()) {
        bool ok = invokeElement(matched);
        matched->Release();
        if (!ok) throw HelperError("Failed to trigger menu item \"" + menuPath[step] + "\".");
        return;
      }
      IUIAutomationExpandCollapsePattern* exp = nullptr;
      if (SUCCEEDED(matched->GetCurrentPatternAs(UIA_ExpandCollapsePatternId, IID_IUIAutomationExpandCollapsePattern, reinterpret_cast<void**>(&exp))) && exp) {
        exp->Expand();
        exp->Release();
        Sleep(60);
      }
      container = matched;
    }
  }

  Json launchApp(std::optional<std::string> appName, std::optional<std::string> bundleId, HWND excludeViewer) {
    std::string target = appName.has_value() && !appName->empty() ? *appName : (bundleId.value_or(""));
    if (target.empty()) throw HelperError("Application name is required for launch_app.");
    std::wstring wtarget = utf8ToWide(target);

    SHELLEXECUTEINFOW sei{};
    sei.cbSize = sizeof(sei);
    sei.fMask = SEE_MASK_NOCLOSEPROCESS;
    sei.lpVerb = L"open";
    sei.lpFile = wtarget.c_str();
    sei.nShow = SW_SHOWNOACTIVATE;
    if (!ShellExecuteExW(&sei)) {
      throw HelperError("Failed to launch application \"" + target + "\" (error " + std::to_string(GetLastError()) + ").");
    }
    DWORD launchedPid = sei.hProcess ? GetProcessId(sei.hProcess) : 0;
    if (sei.hProcess) CloseHandle(sei.hProcess);
    Sleep(300);

    auto windows = listWindows(excludeViewer);
    std::string lower = toLowerAscii(target);
    const WindowInfo* found = nullptr;
    for (const auto& w : windows) {
      if (launchedPid != 0 && w.pid == launchedPid) {
        found = &w;
        break;
      }
      if (toLowerAscii(w.appName) == lower) found = &w;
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

  static void toVirtualScreenCoords(double x, double y, LONG& outX, LONG& outY) {
    int vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
    int vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
    int vw = std::max(1, GetSystemMetrics(SM_CXVIRTUALSCREEN) - 1);
    int vh = std::max(1, GetSystemMetrics(SM_CYVIRTUALSCREEN) - 1);
    outX = static_cast<LONG>(std::lround(((x - vx) * 65535.0) / vw));
    outY = static_cast<LONG>(std::lround(((y - vy) * 65535.0) / vh));
  }

  static void sendMouseMove(double sx, double sy) {
    INPUT in{};
    in.type = INPUT_MOUSE;
    toVirtualScreenCoords(sx, sy, in.mi.dx, in.mi.dy);
    in.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    SendInput(1, &in, sizeof(in));
  }

  static void sendMouseClick(double sx, double sy, bool right, int clickCount) {
    sendMouseMove(sx, sy);
    DWORD downFlag = right ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_LEFTDOWN;
    DWORD upFlag = right ? MOUSEEVENTF_RIGHTUP : MOUSEEVENTF_LEFTUP;
    for (int i = 0; i < clickCount; ++i) {
      INPUT pair[2]{};
      pair[0].type = INPUT_MOUSE;
      pair[0].mi.dwFlags = downFlag;
      pair[1].type = INPUT_MOUSE;
      pair[1].mi.dwFlags = upFlag;
      SendInput(2, pair, sizeof(INPUT));
      if (i + 1 < clickCount) Sleep(30);
    }
  }

  static void sendMouseDrag(double sx, double sy, double ex, double ey) {
    sendMouseMove(sx, sy);
    INPUT down{};
    down.type = INPUT_MOUSE;
    down.mi.dwFlags = MOUSEEVENTF_LEFTDOWN;
    SendInput(1, &down, sizeof(down));
    Sleep(30);
    sendMouseMove(ex, ey);
    Sleep(30);
    INPUT up{};
    up.type = INPUT_MOUSE;
    up.mi.dwFlags = MOUSEEVENTF_LEFTUP;
    SendInput(1, &up, sizeof(up));
  }

  static void sendUnicodeText(const std::string& text) {
    std::wstring w = utf8ToWide(text);
    if (w.empty()) return;
    std::vector<INPUT> seq;
    seq.reserve(w.size() * 2);
    for (wchar_t ch : w) {
      INPUT down{};
      down.type = INPUT_KEYBOARD;
      down.ki.wScan = static_cast<WORD>(ch);
      down.ki.dwFlags = KEYEVENTF_UNICODE;
      seq.push_back(down);
      INPUT up = down;
      up.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
      seq.push_back(up);
    }
    SendInput(static_cast<UINT>(seq.size()), seq.data(), sizeof(INPUT));
  }

  static WORD resolveVirtualKey(const std::string& name) {
    std::string k = toLowerAscii(name);
    if (k == "return" || k == "enter") return VK_RETURN;
    if (k == "tab") return VK_TAB;
    if (k == "space") return VK_SPACE;
    if (k == "backspace") return VK_BACK;
    if (k == "delete") return VK_DELETE;
    if (k == "escape" || k == "esc") return VK_ESCAPE;
    if (k == "left") return VK_LEFT;
    if (k == "right") return VK_RIGHT;
    if (k == "up") return VK_UP;
    if (k == "down") return VK_DOWN;
    if (k == "home") return VK_HOME;
    if (k == "end") return VK_END;
    if (k == "pageup") return VK_PRIOR;
    if (k == "pagedown") return VK_NEXT;
    if (k.size() == 1) {
      char c = k[0];
      if (c >= 'a' && c <= 'z') return static_cast<WORD>('A' + (c - 'a'));
      if (c >= '0' && c <= '9') return static_cast<WORD>(c);
    }
    throw HelperError("Unknown key name \"" + name + "\".");
  }

  static void sendKey(const std::string& keyName, const std::vector<std::string>& modifiers) {
    WORD vk = resolveVirtualKey(keyName);
    std::vector<WORD> modVks;
    for (const auto& m : modifiers) {
      std::string lm = toLowerAscii(m);
      if (lm == "ctrl" || lm == "control") modVks.push_back(VK_CONTROL);
      else if (lm == "shift") modVks.push_back(VK_SHIFT);
      else if (lm == "alt" || lm == "option") modVks.push_back(VK_MENU);
      else if (lm == "win" || lm == "cmd" || lm == "command" || lm == "meta") modVks.push_back(VK_LWIN);
    }
    std::vector<INPUT> seq;
    for (WORD mv : modVks) {
      INPUT in{};
      in.type = INPUT_KEYBOARD;
      in.ki.wVk = mv;
      seq.push_back(in);
    }
    {
      INPUT down{};
      down.type = INPUT_KEYBOARD;
      down.ki.wVk = vk;
      seq.push_back(down);
      INPUT up = down;
      up.ki.dwFlags = KEYEVENTF_KEYUP;
      seq.push_back(up);
    }
    for (auto it = modVks.rbegin(); it != modVks.rend(); ++it) {
      INPUT in{};
      in.type = INPUT_KEYBOARD;
      in.ki.wVk = *it;
      in.ki.dwFlags = KEYEVENTF_KEYUP;
      seq.push_back(in);
    }
    if (!seq.empty()) SendInput(static_cast<UINT>(seq.size()), seq.data(), sizeof(INPUT));
  }

  static void sendScroll(int dx, int dy) {
    if (dy != 0) {
      INPUT in{};
      in.type = INPUT_MOUSE;
      in.mi.dwFlags = MOUSEEVENTF_WHEEL;
      in.mi.mouseData = static_cast<DWORD>(dy * WHEEL_DELTA);
      SendInput(1, &in, sizeof(in));
    }
    if (dx != 0) {
      INPUT in{};
      in.type = INPUT_MOUSE;
      in.mi.dwFlags = MOUSEEVENTF_HWHEEL;
      in.mi.mouseData = static_cast<DWORD>(dx * WHEEL_DELTA);
      SendInput(1, &in, sizeof(in));
    }
  }
};

// ---------------------------------------------------------------------------
// JSON-RPC Dispatcher
// ---------------------------------------------------------------------------

Json buildDoctorReport(const WindowsAutomationController& ax, const GdiPlusRuntime& gdip) {
  bool axOk = ax.isAccessibilityReady();
  bool scOk = gdip.ready();
  Json report = Json::makeObject();
  report.objVal["supported"] = Json::makeBool(true);
  report.objVal["platform"] = Json::makeString("win32");
  report.objVal["helperAvailable"] = Json::makeBool(true);
  report.objVal["accessibility"] = Json::makeString(axOk ? "granted" : "denied");
  report.objVal["screenRecording"] = Json::makeString(scOk ? "granted" : "denied");
  if (!axOk || !scOk) {
    std::string reason = !axOk ? "Windows UI Automation COM initialization failed." : "Windows GDI+ screen capture initialization failed.";
    report.objVal["reason"] = Json::makeString(reason);
    report.objVal["guidance"] = Json::makeString("Run inside an interactive Windows desktop session (not a headless service) and try /computer-use doctor again.");
  }
  return report;
}

Json dispatchMethod(
    const std::string& method,
    const Json& params,
    WindowsAutomationController& ax,
    const GdiPlusRuntime& gdip,
    ViewerWindowController& viewer) {
  if (method == "doctor") {
    return buildDoctorReport(ax, gdip);
  }
  if (method == "windows.list") {
    Json arr = Json::makeArray();
    for (const auto& w : ax.listWindows(viewer.viewerHwnd())) arr.arrVal.push_back(w.toJson());
    return arr;
  }
  if (method == "observe") {
    std::string sessionKey = params.getString("sessionKey").value_or("default");
    std::string label = params.getString("label").value_or("Agent");
    bool includeScreenshot = params.getBool("includeScreenshot").value_or(true);
    int maxDepth = static_cast<int>(params.getInt("maxDepth").value_or(4));
    auto [win, axTree] = ax.inspectWindow(params.getInt("windowId"), params.getString("appName"), maxDepth, viewer.viewerHwnd());

    std::optional<Json> screenshot;
    std::optional<std::string> note;
    if (includeScreenshot) {
      try {
        screenshot = captureWindowScreenshot(reinterpret_cast<HWND>(static_cast<intptr_t>(win.windowId)));
      } catch (const std::exception& e) {
        note = e.what();
      }
    }

    ViewerSessionState vs;
    vs.sessionKey = sessionKey;
    vs.label = label;
    vs.appName = win.appName;
    vs.windowId = win.windowId;
    vs.windowTitle = win.title;
    vs.state = "active";
    vs.winWidth = win.bounds.width;
    vs.winHeight = win.bounds.height;
    viewer.upsertSession(vs);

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
    std::string label = params.getString("label").value_or("Agent");
    const Json* input = params.get("input");
    Json empty = Json::makeObject();
    Json result = ax.performAct(input ? *input : empty, viewer.viewerHwnd());

    ViewerSessionState vs;
    vs.sessionKey = sessionKey;
    vs.label = label;
    vs.appName = result.getString("appName").value_or("");
    vs.windowId = result.getInt("windowId").value_or(0);
    vs.windowTitle = result.getString("windowTitle").value_or("");
    vs.state = "active";
    viewer.upsertSession(vs);

    if (const Json* cur = result.get("cursor"); cur && cur->isObject()) {
      auto cx = cur->getNumber("x");
      auto cy = cur->getNumber("y");
      if (cx && cy) viewer.updateCursor(sessionKey, *cx, *cy, vs.windowId, 0, 0);
    }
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
    ViewerSessionState vs;
    vs.sessionKey = params.getString("sessionKey").value_or("default");
    vs.label = params.getString("label").value_or("Agent");
    vs.appName = params.getString("appName").value_or("");
    vs.windowId = params.getInt("windowId").value_or(0);
    vs.windowTitle = params.getString("windowTitle").value_or("");
    vs.state = params.getString("state").value_or("active");
    viewer.upsertSession(vs);
    return Json::makeNull();
  }
  if (method == "viewer.preview") {
    ViewerPreviewState p;
    p.sessionKey = params.getString("sessionKey").value_or("default");
    p.label = params.getString("label").value_or("Agent");
    p.appName = params.getString("appName").value_or("");
    p.windowId = params.getInt("windowId").value_or(0);
    p.summary = params.getString("summary").value_or("Pending action");
    p.highRisk = params.getBool("highRisk").value_or(false);
    auto x = params.getNumber("x");
    auto y = params.getNumber("y");
    if (x && y) {
      p.hasRect = true;
      p.x = *x;
      p.y = *y;
      p.width = params.getNumber("width").value_or(24.0);
      p.height = params.getNumber("height").value_or(24.0);
    }
    viewer.setPreview(p);
    return Json::makeNull();
  }
  if (method == "viewer.clearPreview") {
    if (auto key = params.getString("sessionKey"); key.has_value()) viewer.clearPreview(*key);
    return Json::makeNull();
  }
  if (method == "window.focus") {
    if (auto wid = params.getInt("windowId"); wid.has_value()) ax.focusWindow(*wid, viewer.viewerHwnd());
    return Json::makeNull();
  }
  throw HelperError("Unknown method " + method);
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  SetProcessDPIAware();

  GdiPlusRuntime gdip;
  WindowsAutomationController ax;

  for (int i = 1; i < argc; ++i) {
    if (std::wcscmp(argv[i], L"--self-test") == 0) {
      writeJsonLine(buildDoctorReport(ax, gdip));
      return 0;
    }
  }

  ViewerWindowController viewer;
  std::string line;
  while (std::getline(std::cin, line)) {
    std::string trimmed = trimAscii(line);
    if (trimmed.empty()) continue;
    JsonParser parser(trimmed);
    auto parsed = parser.parse();
    if (!parsed.has_value() || !parsed->isObject()) continue;
    auto methodOpt = parsed->getString("method");
    if (!methodOpt.has_value()) continue;
    if (*methodOpt == "helper.shutdown") break;
    const Json* id = parsed->get("id");
    if (!id) continue;
    const Json* params = parsed->get("params");
    Json emptyParams = Json::makeObject();
    try {
      Json res = dispatchMethod(*methodOpt, (params && params->isObject()) ? *params : emptyParams, ax, gdip, viewer);
      sendResult(*id, res);
    } catch (const std::exception& e) {
      sendError(*id, e.what());
    }
  }

  viewer.shutdown();
  return 0;
}
