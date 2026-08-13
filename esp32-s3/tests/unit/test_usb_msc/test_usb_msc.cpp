#include <Arduino.h>
#include <unity.h>

#include "Config.h"
#include "USBMscManager.h"

using usbMsc::Owner;
using usbMsc::TransferPlan;

// Geometry of the medium under test: a 1 GB card at the only sector size an
// SDHC/SDXC card ever reports, with the production bounce-buffer capacity.
static constexpr uint32_t SECTOR = cfg::USB_MSC_SECTOR_SIZE;    // 512
static constexpr uint32_t CAPACITY = cfg::USB_MSC_IO_BUF_SIZE;  // 4096
static constexpr uint32_t CARD_SECTORS = 2000000;

static TransferPlan plan(uint32_t lba, uint32_t offset, uint32_t bufsize) {
    return usbMsc::planTransfer(lba, offset, bufsize, SECTOR, CAPACITY, CARD_SECTORS);
}

// --------------------------------------------------------------------------
// decideOwner — the whole ownership policy
// --------------------------------------------------------------------------

void test_owner_is_msc_when_all_conditions_met() {
    TEST_ASSERT_EQUAL(static_cast<int>(Owner::Msc),
                      static_cast<int>(usbMsc::decideOwner(true, true, false)));
}

void test_no_host_keeps_card_with_camera() {
    TEST_ASSERT_EQUAL(static_cast<int>(Owner::Sd),
                      static_cast<int>(usbMsc::decideOwner(false, true, false)));
}

void test_host_present_but_not_allowed_keeps_card() {
    // The runtime hot toggle: cable still plugged, sharing switched off.
    TEST_ASSERT_EQUAL(static_cast<int>(Owner::Sd),
                      static_cast<int>(usbMsc::decideOwner(true, false, false)));
}

void test_sleep_pending_wins_over_everything() {
    TEST_ASSERT_EQUAL(static_cast<int>(Owner::Sd),
                      static_cast<int>(usbMsc::decideOwner(true, true, true)));
}

void test_decide_owner_is_pure() {
    // Same inputs must give the same answer every time: update() calls this on
    // every loop() tick and only acts on a change, so any hidden state here
    // would show up as the drive flickering on the host.
    for (int i = 0; i < 5; ++i) {
        TEST_ASSERT_EQUAL(static_cast<int>(Owner::Msc),
                          static_cast<int>(usbMsc::decideOwner(true, true, false)));
        TEST_ASSERT_EQUAL(static_cast<int>(Owner::Sd),
                          static_cast<int>(usbMsc::decideOwner(true, false, false)));
    }
}

// --------------------------------------------------------------------------
// planTransfer — (lba, offset, bufsize) → whole-sector I/O
// --------------------------------------------------------------------------

void test_single_aligned_sector() {
    const TransferPlan p = plan(100, 0, SECTOR);
    TEST_ASSERT_TRUE(p.valid);
    TEST_ASSERT_EQUAL_UINT32(100, p.startSector);
    TEST_ASSERT_EQUAL_UINT32(1, p.sectorCount);
    TEST_ASSERT_EQUAL_UINT32(0, p.byteOffset);
    TEST_ASSERT_EQUAL_UINT32(SECTOR, p.byteCount);
}

void test_full_buffer_is_eight_sectors() {
    const TransferPlan p = plan(0, 0, CAPACITY);
    TEST_ASSERT_TRUE(p.valid);
    TEST_ASSERT_EQUAL_UINT32(0, p.startSector);
    TEST_ASSERT_EQUAL_UINT32(CAPACITY / SECTOR, p.sectorCount);
    TEST_ASSERT_EQUAL_UINT32(CAPACITY, p.byteCount);
}

void test_offset_folds_into_the_start_sector() {
    // An offset of a whole sector must advance the LBA, not stay in sector 10.
    const TransferPlan p = plan(10, SECTOR, SECTOR);
    TEST_ASSERT_TRUE(p.valid);
    TEST_ASSERT_EQUAL_UINT32(11, p.startSector);
    TEST_ASSERT_EQUAL_UINT32(0, p.byteOffset);
    TEST_ASSERT_EQUAL_UINT32(1, p.sectorCount);
}

void test_partial_offset_within_a_sector() {
    // 100 bytes at byte 200 of sector 5: one sector covers it, and the payload
    // sits 200 bytes into the bounce buffer. This is the read-modify-write case.
    const TransferPlan p = plan(5, 200, 100);
    TEST_ASSERT_TRUE(p.valid);
    TEST_ASSERT_EQUAL_UINT32(5, p.startSector);
    TEST_ASSERT_EQUAL_UINT32(200, p.byteOffset);
    TEST_ASSERT_EQUAL_UINT32(1, p.sectorCount);
    TEST_ASSERT_EQUAL_UINT32(100, p.byteCount);
}

void test_unaligned_span_rounds_out_to_two_sectors() {
    // Starts 400 bytes in and runs 300 bytes → crosses into the next sector.
    const TransferPlan p = plan(7, 400, 300);
    TEST_ASSERT_TRUE(p.valid);
    TEST_ASSERT_EQUAL_UINT32(7, p.startSector);
    TEST_ASSERT_EQUAL_UINT32(400, p.byteOffset);
    TEST_ASSERT_EQUAL_UINT32(2, p.sectorCount);
    TEST_ASSERT_EQUAL_UINT32(300, p.byteCount);
}

void test_bufsize_not_a_sector_multiple() {
    const TransferPlan p = plan(3, 0, 700);
    TEST_ASSERT_TRUE(p.valid);
    TEST_ASSERT_EQUAL_UINT32(2, p.sectorCount);
    TEST_ASSERT_EQUAL_UINT32(700, p.byteCount);
}

void test_oversized_request_is_clamped_to_buffer() {
    // Must never plan more sectors than the bounce buffer can hold; a short
    // return is legal, an overrun is not.
    const TransferPlan p = plan(0, 0, CAPACITY * 4);
    TEST_ASSERT_TRUE(p.valid);
    TEST_ASSERT_EQUAL_UINT32(CAPACITY / SECTOR, p.sectorCount);
    TEST_ASSERT_TRUE(p.byteCount <= CAPACITY);
}

void test_last_sector_is_reachable() {
    const TransferPlan p = plan(CARD_SECTORS - 1, 0, SECTOR);
    TEST_ASSERT_TRUE(p.valid);
    TEST_ASSERT_EQUAL_UINT32(CARD_SECTORS - 1, p.startSector);
}

void test_lba_at_capacity_is_rejected() { TEST_ASSERT_FALSE(plan(CARD_SECTORS, 0, SECTOR).valid); }

void test_lba_past_capacity_is_rejected() {
    TEST_ASSERT_FALSE(plan(CARD_SECTORS + 1000, 0, SECTOR).valid);
}

void test_span_running_off_the_end_is_rejected() {
    // Starts inside the card but the 8-sector span would wrap past the end.
    TEST_ASSERT_FALSE(plan(CARD_SECTORS - 2, 0, CAPACITY).valid);
}

void test_large_lba_does_not_overflow_32_bit_math() {
    // 4 M sectors * 512 B overflows a uint32_t byte address; the plan must
    // still land on the right sector (this is a ~32 GB card).
    constexpr uint32_t BIG_CARD_SECTORS = 62500000;
    constexpr uint32_t BIG_LBA = 60000000;
    const TransferPlan p =
        usbMsc::planTransfer(BIG_LBA, 0, SECTOR, SECTOR, CAPACITY, BIG_CARD_SECTORS);
    TEST_ASSERT_TRUE(p.valid);
    TEST_ASSERT_EQUAL_UINT32(BIG_LBA, p.startSector);
    TEST_ASSERT_EQUAL_UINT32(1, p.sectorCount);
}

void test_degenerate_geometry_is_rejected() {
    TEST_ASSERT_FALSE(usbMsc::planTransfer(0, 0, SECTOR, 0, CAPACITY, CARD_SECTORS).valid);
    TEST_ASSERT_FALSE(usbMsc::planTransfer(0, 0, 0, SECTOR, CAPACITY, CARD_SECTORS).valid);
    TEST_ASSERT_FALSE(usbMsc::planTransfer(0, 0, SECTOR, SECTOR, CAPACITY, 0).valid);
    // Bounce buffer smaller than one sector: nothing can be planned.
    TEST_ASSERT_FALSE(usbMsc::planTransfer(0, 0, SECTOR, SECTOR, 256, CARD_SECTORS).valid);
}

// --------------------------------------------------------------------------
// Compiled-out default state (this suite runs on the wokwi env, which never
// defines ENABLE_USB_MSC)
// --------------------------------------------------------------------------

#ifndef ENABLE_USB_MSC
void test_feature_is_inert_when_compiled_out() {
    TEST_ASSERT_FALSE(usbMsc::begin());
    TEST_ASSERT_FALSE(usbMsc::isMscActive());
    TEST_ASSERT_FALSE(usbMsc::isHostConnected());
    TEST_ASSERT_EQUAL(static_cast<int>(Owner::Sd), static_cast<int>(usbMsc::currentOwner()));
    // The runtime flag still tracks, and update() stays a no-op either way.
    usbMsc::disable();
    TEST_ASSERT_FALSE(usbMsc::isMscAllowed());
    usbMsc::enable();
    TEST_ASSERT_TRUE(usbMsc::isMscAllowed());
    usbMsc::update();
    TEST_ASSERT_FALSE(usbMsc::isMscActive());
}
#endif

void setUp(void) {}
void tearDown(void) {
    // planTransfer/decideOwner are pure; only the runtime flag persists.
    usbMsc::enable();
}

void setup() {
    Serial.begin(115200);
    delay(2000);

    UNITY_BEGIN();
    RUN_TEST(test_owner_is_msc_when_all_conditions_met);
    RUN_TEST(test_no_host_keeps_card_with_camera);
    RUN_TEST(test_host_present_but_not_allowed_keeps_card);
    RUN_TEST(test_sleep_pending_wins_over_everything);
    RUN_TEST(test_decide_owner_is_pure);
    RUN_TEST(test_single_aligned_sector);
    RUN_TEST(test_full_buffer_is_eight_sectors);
    RUN_TEST(test_offset_folds_into_the_start_sector);
    RUN_TEST(test_partial_offset_within_a_sector);
    RUN_TEST(test_unaligned_span_rounds_out_to_two_sectors);
    RUN_TEST(test_bufsize_not_a_sector_multiple);
    RUN_TEST(test_oversized_request_is_clamped_to_buffer);
    RUN_TEST(test_last_sector_is_reachable);
    RUN_TEST(test_lba_at_capacity_is_rejected);
    RUN_TEST(test_lba_past_capacity_is_rejected);
    RUN_TEST(test_span_running_off_the_end_is_rejected);
    RUN_TEST(test_large_lba_does_not_overflow_32_bit_math);
    RUN_TEST(test_degenerate_geometry_is_rejected);
#ifndef ENABLE_USB_MSC
    RUN_TEST(test_feature_is_inert_when_compiled_out);
#endif
    UNITY_END();
}

void loop() { delay(1000); }
