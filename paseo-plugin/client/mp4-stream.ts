import {previewBytes} from '../shared/preview-registry.ts';

const web=globalThis as any;
type RangeRead=(offset:number)=>Promise<Uint8Array>;
type Segment={id:number;buffer:ArrayBuffer};
export const canStreamMp4=(mime:string,size:number)=>mime==='video/mp4'&&size>=previewBytes.streamThreshold&&
  size<=previewBytes.mp4Stream&&!!web.MediaSource?.isTypeSupported;

/** Remux MP4 samples without transcoding. A single range read is outstanding.
 * MP4Box can jump directly to a trailing moov and back to the selected keyframe. */
export async function streamMp4(size:number,read:RangeRead,failed:(reason:unknown)=>void){
  const {createFile,MP4BoxBuffer}=await import('mp4box');
  const source=new web.MediaSource(),uri=web.URL.createObjectURL(source);
  const file=createFile(true),tracks=new Map<number,any>(),queue:Segment[]=[];
  let video:any,offset=0,ready=false,disposed=false,busy=false,eof=false;
  let seek:number|undefined,metadataBytes=0,stalled=0;
  const bufferedAhead=()=>{
    const ranges=video?.buffered,time=video?.currentTime||0;
    for(let i=0;i<ranges?.length;i++)if(ranges.start(i)<=time+.15&&ranges.end(i)>time)return ranges.end(i)-time;
    return 0;
  };
  function release(){
    if(disposed)return;
    disposed=true;file.stop();queue.length=0;
    web.removeEventListener('pagehide',release);
    source.removeEventListener('sourceopen',pump);
    video?.removeEventListener('timeupdate',pump);
    video?.removeEventListener('seeking',jump);
    for(const track of tracks.values()){
      track.removeEventListener('updateend',pump);track.removeEventListener('error',fail);
    }
    web.URL.revokeObjectURL(uri);
  }
  function fail(reason:unknown){if(!disposed){release();failed(reason);}}
  function jump(){
    if(!ready||disposed||bufferedAhead()>.2)return;
    seek=video.currentTime;pump();
  }
  file.onError=(_module,message)=>{throw Error(message);};
  file.onReady=info=>{
    const duration=info.duration/info.timescale;
    if(info.isFragmented||!info.videoTracks.length||!Number.isFinite(duration)||duration<=0)throw Error('Unsupported MP4 layout');
    source.duration=duration;
    for(const track of [info.videoTracks[0],info.audioTracks[0]].filter(Boolean)){
      const type=(track.video?'video':'audio')+'/mp4; codecs="'+track.codec+'"';
      if(!web.MediaSource.isTypeSupported(type))throw Error('Unsupported MP4 codec');
      const buffer=source.addSourceBuffer(type);
      tracks.set(track.id,buffer);buffer.addEventListener('updateend',pump);buffer.addEventListener('error',fail);
      file.setSegmentOptions(track.id,null,{nbSamples:24,rapAlignement:false});
    }
    for(const init of file.initializeSegmentation('per-track'))queue.push(init);
    ready=true;file.start();
  };
  file.onSegment=(id,_user,buffer,next)=>{
    queue.push({id,buffer});file.releaseUsedSamples(id,next);
  };
  async function pump(){
    if(busy||disposed||!video||source.readyState==='closed'||[...tracks.values()].some(t=>t.updating))return;
    busy=true;
    try{
      while(!disposed){
        const segment=queue.shift();
        if(segment){tracks.get(segment.id).appendBuffer(segment.buffer);return;}
        if(seek!==undefined){
          offset=file.seek(Math.max(0,seek-.15),true).offset;seek=undefined;eof=false;stalled=0;
        }
        if(eof){if(source.readyState==='open')source.endOfStream();return;}
        if(bufferedAhead()>=15)return;
        for(const buffer of tracks.values()){
          if(buffer.buffered.length&&buffer.buffered.start(0)<video.currentTime-30){
            buffer.remove(0,video.currentTime-15);return;
          }
        }
        if(!Number.isSafeInteger(offset)||offset<0||offset>=size)throw Error('Invalid MP4 offset');
        const bytes=await read(offset);
        if(disposed)return;
        if(seek!==undefined)continue;
        if(!ready&&(metadataBytes+=bytes.length)>32*1024*1024)throw Error('MP4 index too large');
        const next=file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length),offset));
        if(next===offset||++stalled>256)throw Error('MP4 parser stalled');
        if(queue.length)stalled=0;
        offset=next;
        if(next>=size){
          if(!ready)throw Error('Missing MP4 index');
          file.flush();eof=true;
        }
      }
    }catch(error){fail(error);}finally{busy=false;}
  }
  web.addEventListener('pagehide',release);
  source.addEventListener('sourceopen',pump);
  return {uri,release,bind(element:any){
    video=element;video.addEventListener('timeupdate',pump);video.addEventListener('seeking',jump);void pump();
  }};
}
