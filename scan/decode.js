// Decode off the UI thread. One transferable frame at a time.
importScripts('vendor/zxing.js');
ZXingWASM.prepareZXingModule({overrides:{locateFile:()=>new URL('vendor/zxing_reader.wasm',self.location.href).href}});
const formats=['EAN13','EAN8','UPCA','UPCE','Code128','Code39','QRCode'];
let canvas;
onmessage=async ({data:frame})=>{
  try{
    let image=frame;
    if(frame instanceof ImageBitmap){
      if(!canvas || canvas.width!==frame.width || canvas.height!==frame.height)
        canvas=new OffscreenCanvas(frame.width,frame.height);
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      ctx.drawImage(frame,0,0);
      image=ctx.getImageData(0,0,frame.width,frame.height);
    }
    const hits=await ZXingWASM.readBarcodes(image,{formats,tryHarder:false,maxNumberOfSymbols:1});
    postMessage({code:hits[0]?.text || '',format:hits[0]?.format});
  }catch{postMessage({failed:true});}
  finally{frame.close?.();}
};
