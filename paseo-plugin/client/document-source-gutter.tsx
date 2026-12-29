import {createElement} from 'react';
import {Platform,Text} from 'react-native';
import {sourceGutter} from './source-layout';
import {editorCodeFontFamily} from './code-font';

// Generated labels keep line numbers out of DOM text selections and copying.
const gutterCss='[data-document-line-number]::before { content: attr(data-document-line-number); }';
export function DocumentGutterStyle(){
  return Platform.OS==='web'?createElement('style',null,gutterCss):null;
}
export function DocumentLineNumber({number,lineHeight,color}:{number:number;lineHeight:number;color:string}){
  const style={width:sourceGutter,minWidth:sourceGutter,flexShrink:0,textAlign:'right' as const,paddingRight:12,color,fontFamily:editorCodeFontFamily,fontSize:11,lineHeight};
  return Platform.OS==='web'?createElement('span',{
    'data-document-line-number':number,'aria-hidden':true,
    style:{...style,boxSizing:'border-box',display:'block',lineHeight:lineHeight+'px',userSelect:'none',WebkitUserSelect:'none',fontVariantNumeric:'tabular-nums'},
  }):<Text selectable={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={style}>{number}</Text>;
}
