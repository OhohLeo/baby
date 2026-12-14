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
 // Bench calibration 2026-12-14: 419 counts read while a multimeter showed
 // 4170 mV at the cell terminals (nominal 9900 gave ~4055 mV).
 assert(adcToMillivolts(413, mv) && mv == 4110);
 assert(adcToMillivolts(419, mv) && mv == 4170);
 assert(percent(3300)==0 && percent(4200)==100);
 assert(percent(2500)==0 && percent(4500)==100 && percent(3950)==72);
 // A HIGH level is ambiguous even at full voltage: never infer a charger
 // from a flat signal, including many minutes of valid observations.
 Model m{};
 Snapshot s;
 for (unsigned t=0;t<=180000;t+=1000) {
   s=observe(m,{true,4200,true},t);
   assert(s.state==State::Unknown && s.voltageMv==4200 && s.levelPct==100);
 }
 // Persistent rising plateau qualifies probable charge; no continuous slope.
 m={};
 for (unsigned t=0;t<15000;t+=1000) s=observe(m,{true,4000,true},t);
 for (unsigned t=15000;t<=30000;t+=1000) s=observe(m,{true,4065,true},t);
 assert(s.state==State::Charging);
 // Reproduce unplugging: one 39mV drop followed by a flat lower plateau.
 for (unsigned t=31000;t<=50000;t+=1000) s=observe(m,{true,4026,true},t);
 assert(s.state==State::NotCharging && s.voltageMv==4026);
 // Reconnection is an upward step, not a forever-rising voltage.
 for (unsigned t=51000;t<=70000;t+=1000) s=observe(m,{true,4103,true},t);
 assert(s.state==State::Charging);
 // Probable charge now holds while the plug context is not disproved, so the
 // LED pulse and the app arrow stay consistent through a flat CV plateau.
 for (unsigned t=71000;t<=170000;t+=1000) s=observe(m,{true,4103,true},t);
 assert(s.state==State::Charging && s.voltageMv==4103);
 // Bench trace 2026-12-14: plugging steps the raw voltage up ~90 mV
 // (IR/charge offset), unplugging steps it down. The level must not jump
 // with the plug: it keeps the pre-plug level as a floor, never decreases
 // while the charge context lasts, and resumes the raw estimate on unplug.
 m={};
 for (unsigned t=0;t<15000;t+=1000) s=observe(m,{true,4016,true},t);
 const int16_t before=s.levelPct;
 assert(before==81);
 bool charging=false; unsigned detected=0;
 for (unsigned t=15000;t<=40000;t+=1000) {
   s=observe(m,{true,4103,true},t);
   assert(s.voltageMv==4103 || t<17000);
   assert(s.levelPct>=before && s.levelPct<=before+2);
   if (!charging && s.state==State::Charging) {charging=true; detected=t;}
 }
 // Latency: a persistent step is reported within ~7 s, not ~30 s.
 assert(charging && detected<=22000);
 // Raw charge voltage settling lower while still plugged never lowers the level.
 for (unsigned t=41000;t<=200000;t+=1000) {
   s=observe(m,{true,4065,true},t);
   assert(s.levelPct>=before);
 }
 // The plug context keeps probable charge and the level floor on the plateau.
 assert(s.state==State::Charging && s.voltageMv==4065 && s.levelPct>=before);
 // Clearing trend evidence for a load change keeps the level context.
 clearEvidence(m);
 for (unsigned t=201000;t<=220000;t+=1000) s=observe(m,{true,4065,true},t);
 assert(s.state==State::Charging && s.levelPct>=before);
 // Unplug: the downward step ends the context; raw-based level resumes.
 for (unsigned t=221000;t<=250000;t+=1000) s=observe(m,{true,4016,true},t);
 assert(s.state==State::NotCharging && s.levelPct==percent(4016));
 // Without a known plug step (boot already charging) the raw estimate is used.
 m={};
 for (unsigned t=0;t<=20000;t+=1000) s=observe(m,{true,4103,true},t);
 assert(s.state==State::Unknown && s.levelPct==percent(4103));
 // Bench 2026-12-14 00:39: replug while the smoothed level still lags the
 // unplug drop. Once charge is detected the shown level never decreases.
 m={};
 for (unsigned t=0;t<20000;t+=1000) s=observe(m,{true,4065,true},t);
 for (unsigned t=20000;t<40000;t+=1000) s=observe(m,{true,4006,true},t);
 assert(s.state==State::NotCharging && s.levelPct>percent(4006));
 charging=false; int16_t atCharge=0;
 for (unsigned t=40000;t<=120000;t+=1000) {
   s=observe(m,{true,4103,true},t);
   if (!charging && s.state==State::Charging) {charging=true; atCharge=s.levelPct;}
   if (charging) assert(s.levelPct>=atCharge);
 }
 assert(charging);
 // Sleep probes every 30 s (true power save between them) keep the history:
 // a replug during sleep is inferred within ~90 s, an unplug likewise.
 m={};
 for (unsigned t=0;t<=150000;t+=30000) s=observe(m,{true,4016,true},t);
 assert(s.state!=State::Charging);
 unsigned plugged=0;
 for (unsigned t=180000;t<=300000;t+=30000) {
   s=observe(m,{true,4103,true},t);
   if (!plugged && s.state==State::Charging) plugged=t;
 }
 assert(plugged && plugged-180000<=90000);
 unsigned unplugged=0;
 for (unsigned t=330000;t<=480000;t+=30000) {
   s=observe(m,{true,4016,true},t);
   if (!unplugged && s.state==State::NotCharging) unplugged=t;
 }
 assert(unplugged && unplugged-330000<=90000);
 // Full estimate follows the charge: a plug rise, the voltage climbing,
 // then 30 min at >=4150 mV with no further rise -> F at 100 %.
 m={};
 for (unsigned t=0;t<20000;t+=1000) s=observe(m,{true,4016,true},t);
 unsigned t=20000; uint16_t v=4103;
 for (;t<40000;t+=1000) s=observe(m,{true,v,true},t);
 assert(s.state==State::Charging);
 int16_t lastLevel=s.levelPct;
 // CC climb: +10 mV per minute up to 4200 mV; the level rises with it.
 for (;v<4200;v+=10) for (unsigned k=0;k<60;++k,t+=1000) {
   s=observe(m,{true,v,true},t);
   assert(s.state==State::Charging);
 }
 assert(s.levelPct>lastLevel);
 const unsigned plateau=t;
 for (;t<plateau+28u*60000u;t+=1000) {
   s=observe(m,{true,4200,true},t);
   assert(s.state==State::Charging);
 }
 for (;t<plateau+31u*60000u;t+=1000) s=observe(m,{true,4200,true},t);
 assert(s.state==State::FullEstimated);
 for (unsigned k=0;k<120;++k,t+=1000) s=observe(m,{true,4200,true},t);
 assert(s.levelPct==100);
 // Unplugging a full battery keeps the estimate while voltage stays high.
 for (unsigned k=0;k<30;++k,t+=1000) s=observe(m,{true,4130,true},t);
 assert(s.state==State::FullEstimated);
 for (unsigned k=0;k<30;++k,t+=1000) s=observe(m,{true,4050,true},t);
 assert(s.state!=State::FullEstimated);
 // A high flat voltage without an observed charge rise is never "full".
 m={};
 for (unsigned k=0;k<=3700;++k) s=observe(m,{true,4200,true},k*1000);
 assert(s.state==State::Unknown);
 // Ordinary two-count Wi-Fi fluctuation and isolated capture droop aren't proof.
 m={};
 for (unsigned t=0;t<=100000;t+=1000) {
   const uint16_t voltage=t==34000?3800:(t%2000==0?4065:4084);
   s=observe(m,{true,voltage,true},t);
   assert(s.state==State::Unknown);
 }
 // A sub-threshold plateau stays ambiguous instead of treating ADC noise as USB.
 m={};
 for (unsigned t=0;t<15000;t+=1000) observe(m,{true,4000,true},t);
 for (unsigned t=15000;t<=40000;t+=1000) s=observe(m,{true,4038,true},t);
 assert(s.state==State::Unknown);
 // The same C confidence expires across millis rollover on a flat plateau.
 m={};
 const uint32_t origin=0xffffd000U;
 for (unsigned dt=0;dt<15000;dt+=1000) observe(m,{true,4000,true},origin+dt);
 for (unsigned dt=15000;dt<=110000;dt+=1000) s=observe(m,{true,4065,true},origin+dt);
 assert(s.state==State::Charging);
 assert(observe(m,{true,4065,true},origin+111000).state==State::Charging);
 // A probable discharge still expires to U across the rollover.
 for (unsigned dt=112000;dt<=140000;dt+=1000) s=observe(m,{true,4016,true},origin+dt);
 assert(s.state==State::NotCharging);
 for (unsigned dt=141000;dt<=240000;dt+=1000) s=observe(m,{true,4016,true},origin+dt);
 assert(s.state==State::Unknown && s.voltageMv==4016);
 // LOW plus high/stable voltage still qualifies estimated full. No HIGH-only F.
 m={};
 for (unsigned t=0;t<=32000;t+=1000) s=observe(m,{true,4190,false},t);
 assert(s.state==State::FullEstimated);
 s=observe(m,{true,3700,false},33000);
 assert(s.state==State::FullEstimated);
 // An ambiguous HIGH alone does not erase the already established full estimate.
 for (unsigned t=34000;t<=40000;t+=1000) s=observe(m,{true,4190,true},t);
 assert(s.state==State::FullEstimated);
 for (unsigned t=41000;t<60000;t+=1000) s=observe(m,{true,4050,true},t);
 assert(s.state!=State::FullEstimated);
 s=observe(m,{false,0,false},60000);
 assert(s.state==State::Unknown && s.voltageMv==-1 && s.levelPct==-1);
 for (unsigned t=61000;t<90000;t+=1000) s=observe(m,{true,4200,false},t);
 assert(s.state!=State::FullEstimated);
 for (unsigned t=90000;t<=93000;t+=1000) s=observe(m,{true,4200,false},t);
 assert(s.state==State::FullEstimated);
 // Sparse timer probes supply actual observations, never invented intermediate ones.
 m={};
 observe(m,{true,4065,true},0);
 observe(m,{true,4065,true},10000);
 observe(m,{true,4026,true},20000);
 assert(observe(m,{true,4026,true},30000).state==State::Unknown);
 assert(observe(m,{true,4026,true},40000).state==State::NotCharging);
 // A long gap cannot join stale reference/candidate observations into new proof.
 m={};
 observe(m,{true,4000,true},0);
 observe(m,{true,4000,true},5000);
 observe(m,{true,4100,true},10000);
 s=observe(m,{true,4100,true},70000);
 assert(s.state==State::Unknown && s.voltageMv==4100);
 // Full qualification also needs observed continuity, not two samples 31s apart.
 m={}; observe(m,{true,4200,false},0);
 assert(observe(m,{true,4200,false},31000).state!=State::FullEstimated);
 // LED cue: probable charge pulses white; low level (<15%) off charge pulses red.
 assert(ledCue({3920,72,State::Charging})==Cue::Charging);
 assert(ledCue({3620,14,State::NotCharging})==Cue::Low);
 assert(ledCue({3620,14,State::Unknown})==Cue::Low);
 assert(ledCue({3620,14,State::Charging})==Cue::Charging);
 assert(ledCue({3640,15,State::NotCharging})==Cue::None);
 assert(ledCue({4200,100,State::FullEstimated})==Cue::None);
 assert(ledCue(unknown())==Cue::None && ledCue(unsupported())==Cue::None);
 s={4200,100,State::FullEstimated};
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
 // U with valid voltage remains a coherent tuple on BOTH transports.
 s={3920,72,State::Unknown};
 assert(formatToken(s,token,sizeof(token)) && std::strcmp(token,"BATTERY:3920,72,U")==0);
 assert(formatJson(s,json,sizeof(json)));
 assert(std::strcmp(json,"{\"supported\":true,\"voltage_mv\":3920,\"level_pct\":72,\"charge_state\":\"unknown\"}")==0);
 auto numericUnknown=unpack(pack(s));
 assert(numericUnknown.state==State::Unknown && numericUnknown.voltageMv==3920 && numericUnknown.levelPct==72);
 auto absentUnknown=unpack(pack(unknown()));
 assert(absentUnknown.state==State::Unknown && absentUnknown.voltageMv==-1 && absentUnknown.levelPct==-1);
 assert(formatJson(absentUnknown,json,sizeof(json)) && std::strstr(json,"\"voltage_mv\":null")!=nullptr);
 // One atomic load carries an entire coherent tuple, including numeric U.
 std::atomic<uint32_t> cache{pack(unknown())};
 std::thread writer([&] {for(int i=0;i<100000;++i) cache.store(pack(i%2 ? Snapshot{3920,72,State::Unknown} : unknown()));});
 for(int i=0;i<100000;++i) {
   auto value=unpack(cache.load());
   assert(value.state==State::Unknown && ((value.voltageMv==-1 && value.levelPct==-1) ||
          (value.voltageMv==3920 && value.levelPct==72)));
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
