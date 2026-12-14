"""Execute real standby orchestration and verify service calls and button intent."""
from pathlib import Path
import subprocess,tempfile,unittest
ROOT=Path(__file__).resolve().parents[1]
HARNESS=r'''
#include "BatteryStandby.h"
#include <cassert>
#include <vector>
using namespace batteryStandby;
static unsigned timeMs=0,probes=0,sleeps=0,paints=0,phase=0;
static bool charging=false, drainOk=true;
static std::vector<int> calls;
static battery::Snapshot sample(){++probes;return {4200,100,charging?battery::State::Charging:battery::State::FullEstimated};}
static Intent button(){if(phase==3) return timeMs<3200?Intent::Measuring:Intent::Long; return phase==1 && timeMs>=1200?Intent::Short:phase==2 && timeMs>=3200?Intent::Long:Intent::None;}
static void wait(unsigned ms){timeMs+=ms;}
static void paint(battery::Snapshot){++paints;}
static void sleep(bool white){assert(white);++sleeps;}
static unsigned now(){return timeMs;}
static bool drain(){calls.push_back(1);return drainOk;}
static void radios(){calls.push_back(2);} static void logger(){calls.push_back(3);}
static bool storage(){calls.push_back(4);return true;} static bool camera(){calls.push_back(5);return true;}
int main(){
 Hooks h{sample,button,wait,paint,sleep,now,nullptr};
 assert(run(h)==Intent::None && probes==2 && sleeps==1 && paints>=1);
 // Standby has no startup hooks: a timer never initializes camera/radios/storage.
 assert(calls.empty());
 charging=true; phase=1; timeMs=0; sleeps=probes=0;
 assert(run(h)==Intent::Short && sleeps==0 && timeMs==1200);
 phase=2;timeMs=0;
 assert(run(h)==Intent::Long && sleeps==0 && timeMs==3200);
 charging=false;phase=3;timeMs=0;
 assert(run(h)==Intent::Long && sleeps==0 && timeMs==3200);
 // Sleep-time probes: one measurement then straight back to sleep (no
 // fixed 1 s awake), except a due low-battery breath which holds ~1.6 s.
 charging=false;phase=0;timeMs=0;sleeps=probes=0;
 Hooks quick{sample,button,wait,paint,sleep,now,[](battery::Snapshot){return 0u;}};
 assert(run(quick)==Intent::None && probes==1 && sleeps==1 && timeMs<=10);
 timeMs=0;sleeps=probes=0;
 Hooks breath{sample,button,wait,paint,sleep,now,[](battery::Snapshot){return 1600u;}};
 assert(run(breath)==Intent::None && sleeps==1 && timeMs>=1600 && timeMs<1700);
 // Full shutdown must drain before any service is destroyed.
 Shutdown s{drain,radios,logger,storage,camera};
 assert(closeServices(s)); assert((calls==std::vector<int>{1,2,3,4,5}));
 calls.clear();drainOk=false;
 assert(!closeServices(s));assert((calls==std::vector<int>{1}));
}
'''
class BatteryStandbyHostTest(unittest.TestCase):
 def test_service_lifecycle_and_button_resume(self):
  with tempfile.TemporaryDirectory() as t:
   p=Path(t);(p/'test.cpp').write_text(HARNESS)
   r=subprocess.run(['g++','-std=c++17','-Wall','-Wextra','-Werror','-I',str(ROOT/'lib/BatteryModel'),'-I',str(ROOT/'lib/BatteryStandby'),str(p/'test.cpp'),str(ROOT/'lib/BatteryStandby/BatteryStandby.cpp'),str(ROOT/'lib/BatteryModel/BatteryModel.cpp'),'-o',str(p/'test')],capture_output=True,text=True)
   self.assertEqual(r.returncode,0,r.stderr)
   r=subprocess.run([str(p/'test')],capture_output=True,text=True);self.assertEqual(r.returncode,0,r.stderr)
if __name__=='__main__':unittest.main()
