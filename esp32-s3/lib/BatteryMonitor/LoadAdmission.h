#pragma once

#include "BatteryMonitor.h"
#if defined(ARDUINO_ARCH_ESP32)
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#else
#include <mutex>
#endif

namespace batteryMonitor {
// Single-request admission and its load reservation are one short transaction.
// Hooks must perform atomics only: never I/O, allocation, logging or task waits.
class LoadAdmission {
   public:
    using Hook = void (*)();
    explicit LoadAdmission(Hook begin = beginLoad, Hook end = endLoad)
        : m_begin(begin), m_end(end) {}
    void open() {
        Guard guard(*this);
        m_open = true;
    }
    bool acquire(const void* owner) {
        Guard guard(*this);
        if (!m_open || m_owner != nullptr || owner == nullptr) return false;
        m_begin();
        m_owner = owner;
        return true;
    }
    void release(const void* owner) {
        Guard guard(*this);
        if (m_owner == nullptr || m_owner != owner) return;
        m_owner = nullptr;
        m_end();
    }
    void close() {
        Guard guard(*this);
        m_open = false;
        if (m_owner == nullptr) return;
        m_owner = nullptr;
        m_end();
    }
    bool active() {
        Guard guard(*this);
        return m_owner != nullptr;
    }

   private:
    class Guard {
       public:
        explicit Guard(LoadAdmission& owner) : m_owner(owner) { m_owner.lock(); }
        ~Guard() { m_owner.unlock(); }

       private:
        LoadAdmission& m_owner;
    };
    void lock() {
#if defined(ARDUINO_ARCH_ESP32)
        taskENTER_CRITICAL(&m_mutex);
#else
        m_mutex.lock();
#endif
    }
    void unlock() {
#if defined(ARDUINO_ARCH_ESP32)
        taskEXIT_CRITICAL(&m_mutex);
#else
        m_mutex.unlock();
#endif
    }
#if defined(ARDUINO_ARCH_ESP32)
    portMUX_TYPE m_mutex = portMUX_INITIALIZER_UNLOCKED;
#else
    std::mutex m_mutex;
#endif
    Hook m_begin;
    Hook m_end;
    const void* m_owner = nullptr;
    bool m_open = false;
};
}  // namespace batteryMonitor
