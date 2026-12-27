/** Font-independent geometry in a 24 × 24 coordinate space. */
export type IconPart = {kind:'line';x1:number;y1:number;x2:number;y2:number}|{kind:'box';x:number;y:number;w:number;h:number;r?:number;fill?:boolean};
const line=(x1:number,y1:number,x2:number,y2:number):IconPart=>({kind:'line',x1,y1,x2,y2});
const box=(x:number,y:number,w:number,h:number,r=0,fill=false):IconPart=>({kind:'box',x,y,w,h,r,fill});
const circle=(x:number,y:number,r:number,fill=false)=>box(x-r,y-r,r*2,r*2,r,fill);
const path=(...points:number[]):IconPart[]=>Array.from({length:points.length/2-1},(_,i)=>line(points[i*2],points[i*2+1],points[i*2+2],points[i*2+3]));
const down=path(6,9,12,15,18,9),right=path(9,6,15,12,9,18),up=path(6,15,12,9,18,15);
const swap=[...path(3,7,21,7,17,3),...path(21,17,3,17,7,21)];
const info=[circle(12,12,9),circle(12,7,1,true),line(12,11,12,17)];
const file=path(5,21,5,3,14,3,19,8,19,21,5,21);
const folded=[...file,...path(14,3,14,8,19,8)];
export const iconShapes:Record<string,IconPart[]>={
 FlaskConical:[line(8,3,16,3),...path(10,3,10,10,4,19,5,21,19,21,20,19,14,10,14,3),line(8,14,16,14)],
 Hash:[line(10,3,6,21),line(18,3,14,21),line(4,9,21,9),line(3,15,20,15)],
 Wrench:[...path(15,3,12,5,11,9,11,11,3,19,5,21,13,13,17,13,21,10,21,6,17,9,14,6,17,3,15,3)],
 CircleMinus:[circle(12,12,9),line(8,12,16,12)],
 GitCommitHorizontal:[circle(12,12,4),line(2,12,8,12),line(16,12,22,12)],
 Upload:[...path(6,9,12,3,18,9),line(12,3,12,16),...path(3,15,3,21,21,21,21,15)],
 FolderUp:[...path(2,20,2,4,9,4,11,7,22,7,22,20,2,20),...path(8,14,12,10,16,14),line(12,10,12,17)],
 FolderPlus:[...path(2,20,2,4,9,4,11,7,22,7,22,20,2,20),line(9,14,15,14),line(12,11,12,17)],
 Send:[...path(2,10,22,2,14,22,10,14,2,10),line(10,14,22,2)],
 Archive:[box(2,4,20,4,1),box(4,8,16,13,1),line(10,12,14,12)],
 Eye:[...path(2,12,5,8,9,6,15,6,19,8,22,12,19,16,15,18,9,18,5,16,2,12),circle(12,12,3)],
 Link:[...path(10,13,8,11,8,8,13,3,17,3,21,7,21,11,16,16),...path(14,11,16,13,16,16,11,21,7,21,3,17,3,13,8,8)],
 Circle:[circle(12,12,9)],Layers:[...path(2,8,12,3,22,8,12,13,2,8),...path(2,12,12,17,22,12),...path(2,16,12,21,22,16)],
 Globe:[circle(12,12,10),box(8,2,8,20,4),line(2,12,22,12)],
 CircleCheck:[circle(12,12,9),...path(8,12,11,15,16,9)],
 Square:[box(3,3,18,18,3)],SquareCheck:[box(3,3,18,18,3),...path(7,12,11,16,17,8)],
 Plus:[line(12,4,12,20),line(4,12,20,12)],
 ChevronsUp:[...path(6,12,12,6,18,12),...path(6,18,12,12,18,18)],
 ChevronsDown:[...path(6,6,12,12,18,6),...path(6,12,12,18,18,12)],
 RotateCcw:[...path(3,4,3,10,9,10),...path(3,10,6,5,12,3,18,5,21,11,20,17,15,21,9,21,4,17)],
 History:[...path(3,4,3,10,9,10),...path(3,10,6,5,12,3,18,5,21,11,20,17,15,21,9,21,4,17),...path(12,8,12,12,15,14)],
 SquareTerminal:[box(2,4,20,16,3),...path(6,9,9,12,6,15),line(12,15,17,15)],
 Calendar:[box(3,5,18,16,2),line(7,3,7,7),line(17,3,17,7),line(3,10,21,10)],
 CalendarDays:[box(3,5,18,16,2),line(7,3,7,7),line(17,3,17,7),line(3,10,21,10),...([7,12,17].flatMap(x=>[circle(x,13,1,true),circle(x,17,1,true)]))],
 SlidersHorizontal:[line(2,6,12,6),circle(15,6,2),line(18,6,22,6),line(2,12,5,12),circle(8,12,2),line(11,12,22,12),line(2,18,11,18),circle(14,18,2),line(17,18,22,18)],
 Bot:[box(3,7,18,13,2),line(8,3,8,7),line(16,3,16,7),line(8,11,8,14),line(16,11,16,14),line(8,17,16,17)],
 Sparkles:[...path(12,3,15,9,21,12,15,15,12,21,9,15,3,12,9,9,12,3),line(19,1,19,5),line(17,3,21,3)],
 Database:[box(3,3,18,18,5),line(3,9,21,9),line(3,15,21,15)],
 ShieldCheck:[...path(12,3,21,7,21,13,18,18,12,22,6,18,3,13,3,7,12,3),...path(7,12,10,15,17,8)],
 Terminal:[box(3,4,18,16,2),...path(7,9,10,12,7,15),line(13,15,17,15)],
 Package:[...path(12,3,21,8,21,18,12,22,3,18,3,8,12,3),...path(3,8,12,13,21,8),line(12,13,12,22),line(8,5,17,10)],
 Puzzle:[...path(3,9,8,9,8,4,12,4,12,9,17,9,17,14,21,14,21,18,17,18,17,21,3,21,3,16,7,16,7,12,3,12,3,9)],
 Activity:[...path(3,12,7,12,10,4,14,20,17,12,21,12)],
 Settings:[circle(12,12,4),...path(9,3,15,3,16,6,19,7,21,11,19,14,18,17,14,20,10,21,7,18,4,16,3,12,5,9,6,6,9,3)],
 ChevronDown:down,ChevronUp:up,ChevronRight:right,ChevronLeft:path(15,6,9,12,15,18),ChevronsUpDown:[...path(8,8,12,4,16,8),...path(8,16,12,20,16,16)],
 Play:path(7,3,21,12,7,21,7,3),Pause:[box(5,4,4,16),box(15,4,4,16)],
 Volume2:[...path(3,9,7,9,12,4,12,20,7,15,3,15,3,9),...path(16,8,18,10,18,14,16,16),...path(19,4,22,8,22,16,19,20)],VolumeX:[...path(3,9,7,9,12,4,12,20,7,15,3,15,3,9),line(16,8,22,16),line(22,8,16,16)],
 Maximize:[...path(3,9,3,3,9,3),...path(15,3,21,3,21,9),...path(21,15,21,21,15,21),...path(9,21,3,21,3,15)],
 Download:[...path(4,16,4,21,20,21,20,16),line(12,3,12,16),...path(6,10,12,16,18,10)],
 ArrowLeft:[...path(11,5,4,12,11,19),line(4,12,21,12)], ArrowLeftRight:swap,GitCompare:swap,
 Ellipsis:[circle(5,12,1.6,true),circle(12,12,1.6,true),circle(19,12,1.6,true)],
 X:[line(6,6,18,18),line(6,18,18,6)],CircleX:[circle(12,12,9),line(8,8,16,16),line(8,16,16,8)],
 Search:[circle(10,10,6),line(15,15,21,21)],Info:info,CircleAlert:[circle(12,12,9),line(12,6,12,12),circle(12,17,1,true)],
 FolderTree:[box(3,3,7,5,1),box(14,10,7,5,1),box(14,18,7,4,1),...path(6,8,6,20,14,20),line(6,12,14,12)],
 List:[circle(4,6,1,true),circle(4,12,1,true),circle(4,18,1,true),line(9,6,21,6),line(9,12,21,12),line(9,18,21,18)],
 GitBranch:[circle(6,5,2),circle(6,19,2),circle(18,5,2),line(6,7,6,17),...path(18,7,18,10,15,13,6,13)],
 Clock:[circle(12,12,9),...path(12,6,12,12,16,14)],
 Copy:[box(8,8,13,13,2),...path(5,16,3,16,3,3,16,3,16,5)],
 ExternalLink:[...path(13,3,21,3,21,11),line(21,3,10,14),...path(9,5,3,5,3,21,19,21,19,15)],
 Lock:[box(5,10,14,11,2),...path(8,10,8,6,10,3,14,3,16,6,16,10),line(12,14,12,17)],
 RefreshCw:[...path(20,8,17,4,10,3,5,6,3,12,5,18,11,21,17,19,20,15),...path(20,3,20,8,15,8)],
 Columns2:[box(3,3,18,18,2),line(12,3,12,21)],Rows3:[box(3,3,18,18,2),line(3,9,21,9),line(3,15,21,15)],
 Folder:[...path(3,20,3,5,10,5,12,8,21,8,21,20,3,20)],
 FolderOpen:[...path(3,19,3,5,10,5,12,8,20,8,20,10),...path(3,19,6,11,23,11,20,19,3,19)],
 File:folded,
 FileText:[...folded,line(8,12,16,12),line(8,16,15,16)],
 FileCode:[...folded,...path(10,11,7,14,10,17),...path(14,11,17,14,14,17)],
 FileConfig:[...folded,line(8,12,16,12),line(8,17,16,17),line(10,10,10,14),line(14,15,14,19)],
 FileVideo:[...folded,...path(10,10,16,14,10,18,10,10)],
 FileImage:[...folded,circle(9,10,1.2),...path(6,19,10,14,13,17,16,13,18,16)],
 FileArchive:[...folded,...[5,8,11,14].map(y=>box(10,y,2,2,0,true)),box(9,17,4,3,0.5)],
 FileLink:[...folded,...path(9,17,16,10,12,10),...path(16,10,16,14)],
 MessageSquare:path(4,3,20,3,20,17,10,17,4,21,4,3),
 Check:path(4,12,10,18,21,5),Pin:[...path(8,3,16,3,15,10,19,14,5,14,9,10,8,3),line(12,14,12,22)],
};
export const genericIcon:IconPart[]=[box(4,4,16,16,3),line(8,12,16,12),line(12,8,12,16)];
export function iconGeometry(name:string){return iconShapes[name]||genericIcon;}
