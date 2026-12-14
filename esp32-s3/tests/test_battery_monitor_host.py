"""Run the actual scheduler/cache with deterministic hardware and publish hooks."""
from pathlib import Path
import subprocess, tempfile, unittest
ROOT=Path(__file__).resolve().parents[1]
HARNESS=r'''
#include "BatteryMonitor.h"
#include "LoadAdmission.h"
#include <atomic>
#include <thread>
#include <cassert>
using namespace battery;
static unsigned reads=0, events=0;
static bool valid=true;
static unsigned voltage=4000;
static bool charge=true;
static bool read(Reading& r) { ++reads; r={valid,static_cast<uint16_t>(voltage),charge}; return valid; }
static void publish(Snapshot s) { ++events; assert(s.state==State::Charging || s.state==State::Unknown); }
static std::atomic<bool> reserving{false}, allowReservation{false}, closeStarted{false}, closed{false};
static std::atomic<int> reservations{0};
static void reserveLoad() {
 ++reservations; reserving=true;
 while(!allowReservation.load()) std::this_thread::yield();
}
static void releaseLoad() { --reservations; }
int main() {
 // Stop must linearize with the complete load reservation, not just its flag.
 batteryMonitor::LoadAdmission admission(reserveLoad,releaseLoad);
 int owner=0, other=0;
 admission.open();
 std::thread start([&]{assert(admission.acquire(&owner));});
 while(!reserving.load()) std::this_thread::yield();
 std::thread stop([&]{closeStarted=true;admission.close();closed=true;});
 while(!closeStarted.load()) std::this_thread::yield();
 assert(!closed.load());
 allowReservation=true; start.join(); stop.join();
 assert(reservations==0 && !admission.active());
 assert(!admission.acquire(&other)); // delayed callback after stop cannot leak a load
 admission.open(); assert(admission.acquire(&other) && reservations==1);
 admission.release(&owner); assert(reservations==1); // old request cannot retire new load
 admission.close(); admission.release(&other);
 assert(reservations==0 && !admission.active());
 batteryMonitor::begin(false,true,0,read);
 batteryMonitor::tick(0,true);
 assert(reads==0 && batteryMonitor::snapshot().state==State::Unsupported);
 batteryMonitor::begin(true,true,0,read);
 batteryMonitor::setPublisher(publish);
 batteryMonitor::tick(0,true);
 assert(reads==1 && batteryMonitor::snapshot().state==State::Unknown);
 batteryMonitor::tick(999,true); assert(reads==1);
 batteryMonitor::tick(1000,true);
 assert(reads==2 && batteryMonitor::snapshot().state==State::Unknown);
 assert(batteryMonitor::snapshot().voltageMv==4000);
 for(unsigned t=2000;t<15000;t+=1000) batteryMonitor::tick(t,false);
 voltage=4065;
 for(unsigned t=15000;t<=30000;t+=1000) batteryMonitor::tick(t,false);
 assert(batteryMonitor::snapshot().state==State::Charging);
 auto oldReads=reads;
 for(int i=0;i<1000;++i) batteryMonitor::snapshot();
 assert(reads==oldReads); // callback getter is cached, never I2C
 auto oldEvents=events;
 batteryMonitor::tick(31000,true); assert(events>oldEvents);
 valid=false; batteryMonitor::tick(32000,true);
 assert(batteryMonitor::snapshot().state==State::Unknown);
 oldEvents=events;
 batteryMonitor::begin(true,false,10000,read);
 batteryMonitor::tick(0,false);
 assert(events==oldEvents); // timer-only probes never publish
 valid=true;
 batteryMonitor::begin(true,true,0,read);
 voltage=4000;
 for(unsigned t=0;t<15000;t+=1000) batteryMonitor::tick(t,false);
 voltage=4065;
 for(unsigned t=15000;t<=30000;t+=1000) batteryMonitor::tick(t,false);
 assert(batteryMonitor::snapshot().state==State::Charging);
 // Foreign-task invalidation queues work; cached getters don't mutate RTC.
 batteryMonitor::loadChanged();
 assert(batteryMonitor::snapshot().state==State::Charging);
 batteryMonitor::tick(30001,false); // boundary must commit even within sample interval
 // A load change voids trend proof, not an established probable charge.
 assert(batteryMonitor::snapshot().state==State::Charging);
 assert(batteryMonitor::snapshot().voltageMv==4065);
 // A known sustained/overlapping workload cannot become cable evidence.
 batteryMonitor::begin(true,true,0,read); voltage=4065;
 for(unsigned t=0;t<=31000;t+=1000) batteryMonitor::tick(t,false);
 assert(batteryMonitor::snapshot().state==State::Unknown);
 batteryMonitor::beginLoad(); batteryMonitor::beginLoad();
 voltage=4150;
 for(unsigned t=32000;t<=62000;t+=1000) batteryMonitor::tick(t,false);
 assert(batteryMonitor::snapshot().state==State::Unknown);
 batteryMonitor::endLoad();
 for(unsigned t=63000;t<=93000;t+=1000) batteryMonitor::tick(t,false);
 assert(batteryMonitor::snapshot().state==State::Unknown);
 batteryMonitor::endLoad();
 for(unsigned t=94000;t<=124000;t+=1000) batteryMonitor::tick(t,false);
 assert(batteryMonitor::snapshot().state==State::Unknown);
 // Estimated-full hysteresis survives load changes while fresh ADC is high.
 batteryMonitor::begin(true,true,0,read); voltage=4200; charge=false;
 for(unsigned t=0;t<=32000;t+=1000) batteryMonitor::tick(t,false);
 assert(sleepWhite(batteryMonitor::snapshot()));
 batteryMonitor::loadChanged(); batteryMonitor::tick(32001,false);
 assert(sleepWhite(batteryMonitor::snapshot()));
 voltage=4050; batteryMonitor::loadChanged(); batteryMonitor::tick(32002,false);
 assert(!sleepWhite(batteryMonitor::snapshot()) && batteryMonitor::snapshot().voltageMv==4050);
 valid=false; batteryMonitor::loadChanged(); batteryMonitor::tick(32003,false);
 assert(batteryMonitor::snapshot().voltageMv==-1);
 valid=true; charge=true;
 // Pending invalidation must already be in RTC before a deep-sleep reset.
 batteryMonitor::begin(true,true,0,read); voltage=4000;
 for(unsigned t=0;t<15000;t+=1000) batteryMonitor::tick(t,false);
 voltage=4065;
 for(unsigned t=15000;t<=30000;t+=1000) batteryMonitor::tick(t,false);
 assert(batteryMonitor::snapshot().state==State::Charging);
 batteryMonitor::loadChanged(); batteryMonitor::tick(30010,false);
 batteryMonitor::begin(true,false,10000,read); batteryMonitor::tick(0,false);
 // The plug context survives load invalidation; real wakes reset history.
 assert(batteryMonitor::snapshot().state==State::Charging && batteryMonitor::snapshot().voltageMv==4065);
 // Retained timer history expires on elapsed sleep time, not millis() reboot.
 batteryMonitor::begin(true,true,0,read); voltage=4000;
 for(unsigned t=0;t<15000;t+=1000) batteryMonitor::tick(t,false);
 voltage=4065;
 for(unsigned t=15000;t<=30000;t+=1000) batteryMonitor::tick(t,false);
 assert(batteryMonitor::snapshot().state==State::Charging);
 // Sleep has no timer probes any more (true power save): every real wake
 // resets history, so a probable charge never survives an unobserved sleep.
 batteryMonitor::begin(true,true,0,read);
 batteryMonitor::tick(0,false);
 assert(batteryMonitor::snapshot().state==State::Unknown && batteryMonitor::snapshot().voltageMv==4065);
}
'''
class BatteryMonitorHostTest(unittest.TestCase):
 def test_scheduler_and_cached_callbacks(self):
  with tempfile.TemporaryDirectory() as t:
   p=Path(t); (p/'test.cpp').write_text(HARNESS)
   r=subprocess.run(['g++','-std=c++17','-pthread','-Wall','-Wextra','-Werror','-I',str(ROOT/'lib/BatteryModel'),'-I',str(ROOT/'lib/BatteryMonitor'),str(p/'test.cpp'),str(ROOT/'lib/BatteryMonitor/BatteryMonitor.cpp'),str(ROOT/'lib/BatteryModel/BatteryModel.cpp'),'-o',str(p/'test')],capture_output=True,text=True)
   self.assertEqual(r.returncode,0,r.stderr)
   r=subprocess.run([str(p/'test')],capture_output=True,text=True); self.assertEqual(r.returncode,0,r.stderr)
if __name__=='__main__': unittest.main()
