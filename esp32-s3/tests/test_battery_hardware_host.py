"""Exercise real PoC I2C register protocol with a deterministic bus peripheral."""
from pathlib import Path
import tempfile, subprocess, unittest
ROOT=Path(__file__).resolve().parents[1]
ARDUINO=r'''
#pragma once
#include <cstdint>
constexpr int LOW=0,HIGH=1,OUTPUT=1,INPUT_PULLUP=2,ESP_OK=0,RTC_GPIO_MODE_OUTPUT_ONLY=1;
using gpio_num_t=int;
inline void delay(unsigned) {}
inline void digitalWrite(int,int) {}
inline void pinMode(int,int) {}
inline int digitalRead(int) {return HIGH;}
inline int rtc_gpio_hold_dis(int){return 0;} inline int rtc_gpio_deinit(int){return 0;}
inline int rtc_gpio_init(int){return 0;} inline int rtc_gpio_set_direction(int,int){return 0;}
inline int rtc_gpio_set_level(int,int){return 0;} inline int rtc_gpio_hold_en(int){return 0;}
'''
WIRE=r'''
#pragma once
#include <cstddef>
#include <cstdint>
struct Bus {
 uint8_t regs[256]={},reg=0,buf[16]={}; unsigned size=0,index=0,writes=0; bool failed=false; bool shortRead=false;
 bool begin(int,int,unsigned){return true;} void setTimeOut(unsigned){}
 void beginTransmission(uint8_t){size=0;} void write(uint8_t v){buf[size++]=v;}
 void write(const uint8_t* v,size_t n){for(size_t i=0;i<n;++i) write(v[i]);}
 int endTransmission(bool=true){reg=buf[0]; if(failed)return 1; if(size==2){++writes; regs[reg]=buf[1]; if(reg==3)regs[4]=buf[1];}return 0;}
 size_t requestFrom(uint8_t,uint8_t n){index=0;return failed?0:shortRead?n-1:n;}
 int read(){return regs[reg+index++];}
};
inline Bus Wire;
'''
FREERTOS=r'''
#pragma once
using SemaphoreHandle_t = int*;
inline int sem;
inline SemaphoreHandle_t xSemaphoreCreateRecursiveMutex(){return &sem;}
inline int xSemaphoreTakeRecursive(SemaphoreHandle_t,unsigned){return 1;}
inline void xSemaphoreGiveRecursive(SemaphoreHandle_t){}
#define pdTRUE 1
#define pdMS_TO_TICKS(x) (x)
'''
HARNESS=r'''
#include "PocHardware.h"
#include <Wire.h>
#include <cassert>
int main(){
 assert(pocHardware::init());
 Wire.regs[2]=0x02; Wire.regs[3]=0x41; Wire.regs[4]=0x41;
 assert(pocHardware::ensureBatteryPower());
 assert(Wire.regs[2]==0x22 && Wire.regs[3]==0x61);
 auto writes=Wire.writes;
 assert(pocHardware::ensureBatteryPower() && Wire.writes==writes);
 Wire.regs[2]=0xff; Wire.regs[4]=0x95; Wire.regs[3]=0;

 Wire.regs[6]=0x9d; Wire.regs[7]=1; //413 counts ->4110mV (calibrated)
 uint16_t mv=0; bool charge=false;
 assert(pocHardware::readBattery(mv,charge) && mv==4110 && charge);
 assert(Wire.regs[2]==0x7f); //EXIO7 input, all other directions preserved
 assert(Wire.regs[3]==0); //sampling must NEVER change battery power
 Wire.shortRead=true; assert(!pocHardware::readBattery(mv,charge)); Wire.shortRead=false;
 Wire.regs[6]=0xff; Wire.regs[7]=0xff;
 assert(!pocHardware::readBattery(mv,charge));
 Wire.failed=true; assert(!pocHardware::readBattery(mv,charge));
 Wire.failed=false; Wire.regs[4]=0xa5; Wire.regs[3]=0x15; Wire.regs[2]=0x22;
 assert(pocHardware::setCameraPower(false));
 assert(Wire.regs[3]==0x1d && Wire.regs[2]==0x2a);
}
'''
class BatteryHardwareHostTest(unittest.TestCase):
 def test_charge_adc_and_preserving_power_writes(self):
  with tempfile.TemporaryDirectory() as t:
   p=Path(t);(p/'Arduino.h').write_text(ARDUINO);(p/'Wire.h').write_text(WIRE)
   for name in ['driver','freertos']:(p/name).mkdir()
   (p/'driver/rtc_io.h').write_text('#include <Arduino.h>\n')
   for name in ['FreeRTOS.h','semphr.h']:(p/'freertos'/name).write_text(FREERTOS)
   (p/'test.cpp').write_text(HARNESS)
   r=subprocess.run(['g++','-std=c++17','-DBOARD_WAVESHARE_POC=1','-I',str(p),'-I',str(ROOT/'include'),'-I',str(ROOT/'lib/PocHardware'),'-I',str(ROOT/'lib/BatteryModel'),'-I',str(ROOT/'lib/WallClock'),str(p/'test.cpp'),str(ROOT/'lib/PocHardware/PocHardware.cpp'),str(ROOT/'lib/BatteryModel/BatteryModel.cpp'),str(ROOT/'lib/WallClock/ClockCodec.cpp'),'-o',str(p/'test')],capture_output=True,text=True)
   self.assertEqual(r.returncode,0,r.stderr)
   r=subprocess.run([str(p/'test')],capture_output=True,text=True);self.assertEqual(r.returncode,0,r.stderr)
if __name__=='__main__': unittest.main()
