#include "BleCommandParser.h"

#include "Logger.h"

namespace bleCommandParser {

ParsedCommand parse(const String& input) {
    ParsedCommand result;
    result.type = CommandType::UNKNOWN;

    if (input.startsWith("PROV:")) {
        result.type = CommandType::PROV;
        String params = input.substring(5);
        int commaIndex = params.indexOf(',');
        if (commaIndex > 0) {
            result.ssid = params.substring(0, commaIndex);
            result.password = params.substring(commaIndex + 1);
        }
    } else if (input == "START_SOFTAP") {
        result.type = CommandType::START_SOFTAP;
    } else if (input.startsWith("HOTSPOT:")) {
        result.type = CommandType::HOTSPOT;
        String params = input.substring(8);
        int commaIndex = params.indexOf(',');
        if (commaIndex > 0) {
            result.ssid = params.substring(0, commaIndex);
            result.password = params.substring(commaIndex + 1);
        }
    } else if (input == "TRANSFER_COMPLETE") {
        result.type = CommandType::TRANSFER_COMPLETE;
    } else if (input == "SLEEP") {
        result.type = CommandType::SLEEP;
    }

    if (result.type == CommandType::UNKNOWN) {
        LOG_WARNING(TAG_BLE, "Unknown command: %s", input.c_str());
    }

    return result;
}

}  // namespace bleCommandParser
