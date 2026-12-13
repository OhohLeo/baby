#ifndef BLE_COMMAND_PARSER_H
#define BLE_COMMAND_PARSER_H

#include <Arduino.h>

namespace bleCommandParser {

enum class CommandType {
    CONNECT,
    SCAN_WIFI,
    HOTSPOT,
    TRANSFER_COMPLETE,
    SLEEP,    // Manual sleep request — emits GOING_TO_SLEEP, then deep sleep.
    STATUS,   // Non-mutating transport query → TRANSPORT:<kind>.
    CAPTURE,  // Capture one photo → PHOTO:<id> or PHOTO_FAILED.
    // Switch the active transport. feature.md §2.1.1: `SWITCH:<kind>`
    // parses on the FIRST `:` like the other prefixed opcodes; `<kind>` ∈
    // `ble | wifi` (the handler validates and emits `SWITCH_FAILED:<kind>`
    // for anything else). The kind string lives in `ParsedCommand::value`.
    SWITCH,
    // Read the camera settings → CAM:<csv>. Bare opcode, no argument.
    GET_CAM,
    GET_BATTERY,
    // Change ONE camera setting → CAM:<csv>, or nothing at all if rejected.
    // `SET_CAM:<key>=<value>` parses on the FIRST ':' like the other prefixed
    // opcodes; the remainder is split on the FIRST '=' into `key` and `value`.
    // One key per command keeps the payload inside the smallest negotiated MTU
    // without a continuation protocol.
    SET_CAM,
    // Read the device clock → CLOCK:<csv>. Bare opcode, no argument.
    GET_CLOCK,
    // Set the device clock → CLOCK:<csv>, or nothing at all if rejected.
    // `SET_CLOCK:<utc>,<utc_offset>` parses on the FIRST ':' like the other
    // prefixed opcodes; the remainder rides in `value` and is split on its
    // FIRST ',' by clockCodec::parseSetClockArgs in the handler.
    SET_CLOCK,
    UNKNOWN
};

struct ParsedCommand {
    CommandType type;
    String ssid;
    String password;
    // SWITCH:<kind> stores the kind string here (ble | wifi).
    // SET_CAM:<key>=<value> stores the value here, with the key in `ssid`
    // (reusing the existing fields rather than widening the struct — every
    // parsed command already carries at most two strings).
    // SET_CLOCK:<utc>,<utc_offset> stores `<utc>,<utc_offset>` here.
    String value;
};

ParsedCommand parse(const String& input);

}  // namespace bleCommandParser

#endif
