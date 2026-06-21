#ifndef STORAGE_H
#define STORAGE_H

#include <cstdint>
#include <cstddef>

namespace storage {

bool initStorage();
bool saveFile(const char* path, const uint8_t* buf, size_t len);

// Ensure a single-level directory exists (creates it if missing). Returns true
// if the directory exists or was created.
bool ensureDir(const char* dir);

}

#endif
