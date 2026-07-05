#ifndef HTTP_SERVER_H
#define HTTP_SERVER_H

#include <Arduino.h>

namespace httpServer {

void start();
void stop();
bool isRunning();
void handleClient();

}

#endif
