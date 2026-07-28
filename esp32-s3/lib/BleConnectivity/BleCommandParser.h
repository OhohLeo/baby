#ifndef BLE_COMMAND_PARSER_H
#define BLE_COMMAND_PARSER_H

#include <Arduino.h>

namespace bleCommandParser {

enum class CommandType {
    CONNECT,
    START_AP,
    SCAN_WIFI,
    HOTSPOT,
    TRANSFER_COMPLETE,
    SLEEP,  // Manual sleep request — emits GOING_TO_SLEEP, then deep sleep.
    UNKNOWN
};

struct ParsedCommand {
    CommandType type;
    String ssid;
    String password;
};

ParsedCommand parse(const String& input);

}  // namespace bleCommandParser

#endif
