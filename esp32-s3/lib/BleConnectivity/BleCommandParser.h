#ifndef BLE_COMMAND_PARSER_H
#define BLE_COMMAND_PARSER_H

#include <Arduino.h>

namespace bleCommandParser {

enum class CommandType {
    PROV,
    START_SOFTAP,
    HOTSPOT,
    TRANSFER_COMPLETE,
    UNKNOWN
};

struct ParsedCommand {
    CommandType type;
    String ssid;
    String password;
};

ParsedCommand parse(const String& input);

}

#endif
