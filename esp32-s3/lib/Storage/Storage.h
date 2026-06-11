#ifndef STORAGE_H
#define STORAGE_H

#include <cstdint>
#include <cstddef>

namespace storage {

bool initStorage();
bool saveFile(const char* path, const uint8_t* buf, size_t len);

}

#endif
