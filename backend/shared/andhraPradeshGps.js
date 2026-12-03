import {ANDHRA_PRADESH_INTERIOR} from './data/andhraPradeshInterior.js';

const ringContains=(ring,x,y)=>{
 let inside=false;
 for(let i=0,j=ring.length-1;i<ring.length;j=i++){
  const [a,b]=ring[i], [c,d]=ring[j];
  if((b>y)!==(d>y) && x<(c-a)*(y-b)/(d-b)+a)inside=!inside;
 }
 return inside;
};

// Run entirely on the server; never send a person's coordinates to a geocoder.
export function isWithinAndhraPradeshInterior(latitude,longitude){
 if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||latitude<12.64||latitude>19.12||longitude<76.78||longitude>84.74)return false;
 return ANDHRA_PRADESH_INTERIOR.some(([exterior,...holes])=>
  ringContains(exterior,longitude,latitude)&&!holes.some(ring=>ringContains(ring,longitude,latitude)));
}
