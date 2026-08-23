#pragma once

#include <cstddef>

#include "CameraHandler.h"

// The on-wire vocabulary for camera settings, in ONE place.
//
// Both transports carry the same four settings — HTTP as JSON
// (`GET`/`PUT /camera`) and BLE as a csv token (`GET_CAM` / `SET_CAM:` →
// `CAM:<csv>`) — and the tokens are identical on both by contract. Keeping the
// spelling here rather than in each handler means the two cannot drift, and a
// new value is added once.
//
// Every parse is strict: an unknown token is rejected rather than coerced to a
// default. The contract says an out-of-range value changes nothing, and
// silently substituting a default would break that in the least visible way
// possible.
namespace cameraCodec {

// Token spellings. Return nullptr for a value outside the enum.
const char* lightFrequency(camera::LightFrequency f);
const char* lowLight(camera::LowLight l);
const char* orientation(camera::Orientation o);
const char* sensorName();

// Strict parsers. Leave the out-param untouched and return false on anything
// not in the vocabulary.
bool parseLightFrequency(const char* token, camera::LightFrequency& out);
bool parseLowLight(const char* token, camera::LowLight& out);
bool parseOrientation(const char* token, camera::Orientation& out);
bool parseExposureBias(const char* token, int8_t& out);

// Apply one `key=value` pair to `s`. Returns false — leaving `s` untouched —
// for an unknown key or an unparseable value. This is the BLE `SET_CAM:`
// payload shape, and the validation the HTTP handler reuses field by field.
bool applyKeyValue(camera::Settings& s, const char* key, const char* value);

// Render the full settings as the `CAM:` csv payload (writable fields first,
// then the read-only facts). Returns the number of characters written,
// excluding the terminator, or 0 if the buffer is too small.
size_t formatCsv(const camera::Settings& s, char* buf, size_t len);

// Sized for the longest possible payload with margin; comfortably inside the
// smallest MTU the Status characteristic negotiates.
constexpr size_t CSV_BUF_SIZE = 160;

}  // namespace cameraCodec
