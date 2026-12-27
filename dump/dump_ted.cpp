#include "ride/TrackData.h"
#include "ride/ted/TrackElementDescriptor.h"
#include "ride/VehicleGeometry.h"
#include "ride/Track.h"
#include <cstdio>
using namespace OpenRCT2;
using namespace OpenRCT2::TrackMetadata;
int main(){
  int n = EnumValue(TrackElemType::count);
  printf("{\"tracks\":[\n");
  for (int t=0;t<n;t++){
    const auto& ted = GetTrackElementDescriptor((TrackElemType)t);
    auto F=[&](TrackElementFlag f){return ted.flags.has(f)?1:0;};
    printf("%s{\"t\":%d,\"len\":%d,\"up\":%d,\"down\":%d,\"tl\":%d,\"tr\":%d,\"tb\":%d,\"ts\":%d,\"inv\":%d,\"helix\":%d",
      t?",":"", t, ted.pieceLength, F(TrackElementFlag::up),F(TrackElementFlag::down),F(TrackElementFlag::turnLeft),F(TrackElementFlag::turnRight),
      F(TrackElementFlag::turnBanked),F(TrackElementFlag::turnSloped),F(TrackElementFlag::normalToInversion),F(TrackElementFlag::helix));
    printf(",\"origin\":%d,\"brakes\":%d,\"booster\":%d", ted.sequenceData.sequences[0].flags.has(SequenceFlag::trackOrigin)?1:0, 0, 0);
    // factors sampled over progress 0..511, emitted compactly
    for (int which=0;which<2;which++){
      int prev=0x7fffffff; bool constv=true; int vals[512];
      for(int p=0;p<512;p++){ vals[p]= which? ted.lateralFactor(p): ted.verticalFactor(p); if(p&&vals[p]!=vals[0]) constv=false;}
      printf(",\"%s\":", which?"lat":"vert");
      if(constv) printf("%d",vals[0]); else { printf("["); for(int p=0;p<512;p++) printf("%s%d",p?",":"",vals[p]); printf("]"); }
      (void)prev;
    }
    printf("}\n");
  }
  printf("],\"pitchAccel\":[");
  for(int p=0;p<128;p++) printf("%s%d",p?",":"", OpenRCT2::RideVehicle::Geometry::getAccelerationFromPitch((VehiclePitch)p));
  printf("],\"pitchVecX\":[");
  for(int p=0;p<128;p++) printf("%s%d",p?",":"", OpenRCT2::RideVehicle::Geometry::getPitchVector32((VehiclePitch)p).x);
  printf("],\"rollH\":[");
  for(int r=0;r<64;r++) printf("%s%d",r?",":"", OpenRCT2::RideVehicle::Geometry::getRollHorizontalComponent((VehicleRoll)r));
  printf("],\"trans\":[");
  for(int i=0;i<16;i++){ int dx=i&1, dy=(i>>1)&1, dz=(i>>2)&1; (void)dx;(void)dy;(void)dz; }
  // translation distance by delta pattern
  CoordsXYZ deltas[8]={{0,0,0},{1,0,0},{0,1,0},{1,1,0},{0,0,1},{1,0,1},{0,1,1},{1,1,1}};
  for(int i=0;i<8;i++) printf("%s%d",i?",":"", OpenRCT2::RideVehicle::Geometry::getTranslationDistance(deltas[i],false));
  printf("],\"transRev\":[");
  for(int i=0;i<8;i++) printf("%s%d",i?",":"", OpenRCT2::RideVehicle::Geometry::getTranslationDistance(deltas[i],true));
  printf("],\"enums\":{");
  printf("\"endStation\":%d,\"beginStation\":%d,\"middleStation\":%d,\"flat\":%d,\"poweredLift\":%d,\"brakeForDrop\":%d,\"waterSplash\":%d,\"blockBrakes\":%d", (int)TrackElemType::endStation,(int)TrackElemType::beginStation,(int)TrackElemType::middleStation,(int)TrackElemType::flat,(int)TrackElemType::poweredLift,(int)TrackElemType::brakeForDrop,(int)TrackElemType::waterSplash,(int)TrackElemType::blockBrakes);
  printf("}}\n");
}
