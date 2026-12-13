"""Run the actual scheduler/cache with deterministic hardware and publish hooks."""
from pathlib import Path
import subprocess, tempfile, unittest
ROOT=Path(__file__).resolve().parents[1]
HARNESS=r'''
#include "BatteryMonitor.h"
#include <cassert>
using namespace battery;
static unsigned reads=0, events=0;
static bool valid=true;
static bool read(Reading& r) { ++reads; r={valid,4200,true}; return valid; }
static void publish(Snapshot s) { ++events; assert(s.state==State::Charging || s.state==State::Unknown); }
int main() {
 batteryMonitor::begin(false,true,0,read);
 batteryMonitor::tick(0,true);
 assert(reads==0 && batteryMonitor::snapshot().state==State::Unsupported);
 batteryMonitor::begin(true,true,0,read);
 batteryMonitor::setPublisher(publish);
 batteryMonitor::tick(0,true);
 assert(reads==1 && batteryMonitor::snapshot().state==State::Unknown);
 batteryMonitor::tick(999,true); assert(reads==1);
 batteryMonitor::tick(1000,true);
 assert(reads==2 && batteryMonitor::snapshot().state==State::Charging);
 auto oldReads=reads;
 for(int i=0;i<1000;++i) batteryMonitor::snapshot();
 assert(reads==oldReads); // callback getter is cached, never I2C
 auto oldEvents=events;
 batteryMonitor::tick(11000,true); assert(events>oldEvents);
 valid=false; batteryMonitor::tick(12000,true);
 assert(batteryMonitor::snapshot().state==State::Unknown);
 oldEvents=events;
 batteryMonitor::begin(true,false,10000,read);
 batteryMonitor::tick(0,false);
 assert(events==oldEvents); // timer-only probes never publish
}
'''
class BatteryMonitorHostTest(unittest.TestCase):
 def test_scheduler_and_cached_callbacks(self):
  with tempfile.TemporaryDirectory() as t:
   p=Path(t); (p/'test.cpp').write_text(HARNESS)
   r=subprocess.run(['g++','-std=c++17','-Wall','-Wextra','-Werror','-I',str(ROOT/'lib/BatteryModel'),'-I',str(ROOT/'lib/BatteryMonitor'),str(p/'test.cpp'),str(ROOT/'lib/BatteryMonitor/BatteryMonitor.cpp'),str(ROOT/'lib/BatteryModel/BatteryModel.cpp'),'-o',str(p/'test')],capture_output=True,text=True)
   self.assertEqual(r.returncode,0,r.stderr)
   r=subprocess.run([str(p/'test')],capture_output=True,text=True); self.assertEqual(r.returncode,0,r.stderr)
if __name__=='__main__': unittest.main()
