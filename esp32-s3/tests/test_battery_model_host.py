"""Execute the production battery model on the host; no Arduino or hardware."""
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
HARNESS = r'''
#include "BatteryModel.h"
#include <cassert>
#include <cstring>
#include <thread>
#include <atomic>
int main() {
 using namespace battery;
 uint16_t mv = 0;
 assert(!adcToMillivolts(1024, mv));
 assert(!adcToMillivolts(0, mv));
 assert(adcToMillivolts(413, mv) && mv == 3997);
 assert(percent(3300)==0 && percent(4200)==100);
 assert(percent(2500)==0 && percent(4500)==100 && percent(3950)==72);
 Model m{};
 assert(observe(m, {true,4200,true}, 0).state == State::Unknown);
 assert(observe(m, {true,4200,true}, 1000).state == State::Charging);
 for (unsigned t=2000;t<40000;t+=1000)
   assert(observe(m, {true,4200,true}, t).state == State::Charging);
 Snapshot s;
 for (unsigned t=40000;t<=75000;t+=1000) s=observe(m,{true,4190,false},t);
 assert(s.state == State::FullEstimated);
 // Isolated capture droop is rejected by the median.
 s=observe(m,{true,3700,false},76000);
 assert(s.state == State::FullEstimated);
 for (unsigned t=77000;t<82000;t+=1000) s=observe(m,{true,4050,false},t);
 assert(s.state == State::NotCharging);
 s=observe(m,{false,0,false},82000);
 assert(s.state==State::Unknown && s.voltageMv==-1 && s.levelPct==-1);
 for (unsigned t=83000;t<=112000;t+=1000) s=observe(m,{true,4200,false},t);
 assert(s.state != State::FullEstimated);
 s=observe(m,{true,4200,false},114000);
 assert(s.state == State::FullEstimated);
 char token[21];
 assert(formatToken(s,token,sizeof(token)) && std::strcmp(token,"BATTERY:4200,100,F")==0);
 assert(!formatToken(s,token,8));
 s=unsupported();
 assert(formatToken(s,token,sizeof(token)) && std::strcmp(token,"BATTERY:-1,-1,X")==0);
 assert(unpack(pack(s)).state==State::Unsupported);
 char json[128];
 assert(formatJson(s,json,sizeof(json)));
 assert(std::strcmp(json,"{\"supported\":false,\"voltage_mv\":null,\"level_pct\":null,\"charge_state\":\"unsupported\"}")==0);
 s={3920,72,State::Charging};
 assert(formatJson(s,json,sizeof(json)));
 assert(std::strcmp(json,"{\"supported\":true,\"voltage_mv\":3920,\"level_pct\":72,\"charge_state\":\"charging\"}")==0);
 assert(std::strcmp(stateName(State::FullEstimated),"full_estimated")==0);
 // One atomic load carries an entire coherent tuple, including failed readings.
 std::atomic<uint32_t> cache{pack(unknown())};
 std::thread writer([&] {for(int i=0;i<100000;++i) cache.store(pack(i%2 ? Snapshot{3920,72,State::Charging} : unknown()));});
 for(int i=0;i<100000;++i) {
   auto value=unpack(cache.load());
   assert((value.state==State::Unknown && value.voltageMv==-1 && value.levelPct==-1) ||
          (value.state==State::Charging && value.voltageMv==3920 && value.levelPct==72));
 }
 writer.join();
 // Sleep/probe scheduling uses elapsed virtual time and unsigned wrap safely.
 Model wrapped{};
 observe(wrapped,{true,4200,false},0xfffff000U);
 observe(wrapped,{true,4200,false},0xfffff3e8U);
 for(unsigned i=2;i<=32;++i) s=observe(wrapped,{true,4200,false},0xfffff000U+i*1000);
 assert(s.state==State::FullEstimated);
 assert(sleepWhite(s) && !sleepWhite(unknown()));
}
'''

class BatteryModelHostTest(unittest.TestCase):
    def test_estimator_and_atomic_wire_snapshot(self):
        with tempfile.TemporaryDirectory() as temp:
            source=Path(temp)/'test.cpp'; source.write_text(HARNESS)
            binary=Path(temp)/'test'
            result=subprocess.run(['g++','-std=c++17','-pthread','-Wall','-Wextra','-Werror',
                '-I',str(ROOT/'lib/BatteryModel'),str(source),
                str(ROOT/'lib/BatteryModel/BatteryModel.cpp'),'-o',str(binary)],capture_output=True,text=True)
            self.assertEqual(result.returncode,0,result.stderr)
            result=subprocess.run([str(binary)],capture_output=True,text=True)
            self.assertEqual(result.returncode,0,result.stderr)

if __name__=='__main__': unittest.main()
