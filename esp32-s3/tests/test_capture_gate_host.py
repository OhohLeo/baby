"""Shutdown must wait for actual worker/frame ownership after result publication."""
from pathlib import Path
import subprocess,tempfile,unittest
ROOT=Path(__file__).resolve().parents[1]
HARNESS=r'''
#include "CaptureGate.h"
#include "BatteryStandby.h"
#include <cassert>
#include <thread>
static captureGate::Gate* draining=nullptr;
static unsigned serviceCalls=0;
static bool drain(){draining->close();return draining->drained();}
static void service(){++serviceCalls;}
static bool closeService(){++serviceCalls;return true;}
int main(){
 captureGate::Gate gate;
 assert(gate.tryAccept()); gate.workerStarted();
 gate.captureCompleted();
 assert(!gate.inFlight()); //ordinary photo result latency unchanged
 assert(!gate.drained()); //preview still owns held frame
 gate.close();
 assert(!gate.tryAccept()); //lateHTTP/button/BLEcannot start newwork
 assert(!gate.drained());
 draining=&gate;
 batteryStandby::Shutdown shutdown{drain,service,service,closeService,closeService};
 assert(!batteryStandby::closeServices(shutdown) && serviceCalls==0);
 gate.workerFinished(); assert(gate.drained());
 assert(batteryStandby::closeServices(shutdown) && serviceCalls==4);
 captureGate::Gate next;
 assert(next.tryAccept()); next.workerStarted();next.captureCompleted();
 assert(next.tryAccept()); //next capture may queue while preview owns frame
 next.workerFinished(); assert(!next.drained());
 next.workerStarted();next.captureCompleted();next.workerFinished();
 assert(next.drained());
 //Close-vs-claim is one atomic boundary: an intake check cannot pass then
 //publish its claim after close has incorrectly reported a drain.
 for(unsigned i=0;i<1000;++i){
   captureGate::Gate boundary;std::atomic<bool> go{false};bool accepted=false;
   std::thread claimant([&]{while(!go.load()){} accepted=boundary.tryAccept();});
   go.store(true);boundary.close();const bool drainedAtClose=boundary.drained();
   claimant.join();assert(!drainedAtClose || !accepted);
   assert(!boundary.tryAccept());
 }
 //Two concurrent surfaces cannot both claim an idle worker.
 captureGate::Gate race; unsigned accepted=0; std::atomic<unsigned> count{0};
 std::thread a([&]{if(race.tryAccept())++count;});
 std::thread b([&]{if(race.tryAccept())++count;});a.join();b.join();
 accepted=count.load();assert(accepted==1);
}
'''
class CaptureGateHostTest(unittest.TestCase):
 def test_preview_ownership_and_closed_intake(self):
  with tempfile.TemporaryDirectory() as t:
   p=Path(t);(p/'test.cpp').write_text(HARNESS)
   r=subprocess.run(['g++','-std=c++17','-pthread','-I',str(ROOT/'lib/CaptureGate'),'-I',str(ROOT/'lib/BatteryStandby'),'-I',str(ROOT/'lib/BatteryModel'),str(p/'test.cpp'),str(ROOT/'lib/BatteryStandby/BatteryStandby.cpp'),str(ROOT/'lib/BatteryModel/BatteryModel.cpp'),'-o',str(p/'test')],capture_output=True,text=True)
   self.assertEqual(r.returncode,0,r.stderr)
   r=subprocess.run([str(p/'test')],capture_output=True,text=True);self.assertEqual(r.returncode,0,r.stderr)
if __name__=='__main__':unittest.main()
