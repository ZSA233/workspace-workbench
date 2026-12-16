import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import net from 'node:net';
import { serviceConnectionSchema } from '../shared/extensions.ts';
import { serviceEndpointKind } from '../shared/service-endpoint.ts';
import { CommunicationsConnection, localServiceToken } from '../server/communications-connection.ts';

test('HTTP is limited to loopback and explicit private IPv4 service addresses',()=>{
  const valid=(endpoint:string)=>serviceConnectionSchema.safeParse({endpoint,projectId:'test'}).success;
  for(const host of ['10.0.0.1','10.255.255.254','172.16.0.1','172.31.255.254','192.168.0.1','192.168.255.254']){
    const endpoint='http://'+host+':8888/api/';
    assert.ok(valid(endpoint),endpoint);
    assert.equal(serviceEndpointKind(endpoint),'lan');
    assert.equal(localServiceToken({endpoint,projectId:'test'}),'');
  }
  for(const endpoint of ['https://example.org/api','http://localhost','http://127.0.0.1:4321','http://[::1]'])assert.ok(valid(endpoint),endpoint);
  for(const host of ['example.org','0.0.0.0','100.64.0.1','169.254.169.254','172.15.255.255','172.32.0.0','192.169.0.1',
    '10.1','0x0a000001','010.0.0.1','167772161','10.1.2.3.example.org','10.1.2.3@public.example','name@10.1.2.3',
    '[::ffff:10.1.2.3]','10.0.0.1:77777','10.1.2.3/api?x=1','10.1.2.3/#x']){
    const endpoint='http://'+host;
    assert.equal(valid(endpoint),false,endpoint);
    assert.throws(()=>new CommunicationsConnection({endpoint,projectId:'test'},()=>''),/invalid/);
  }
  assert.equal(serviceConnectionSchema.safeParse({projectId:'test',endpoint:'https://example.org',publicUrl:'http://10.1.2.3'}).success,false);
});

test('LAN requests go directly to the configured IP and port, keep the prefix and never follow redirects',async t=>{
  const calls:string[]=[];
  const fixture=createServer((req,res)=>{
    calls.push(req.method+' '+req.url);
    assert.equal(req.headers.authorization,'Bearer fixture');
    assert.equal(req.headers.host,'10.12.13.14:45678');
    if(req.url==='/prefix/redirect'){res.writeHead(307,{Location:'https://example.invalid/other'});res.end();return;}
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({product:'project-communications-service',apiVersion:1}));
  });
  await new Promise<void>(resolve=>fixture.listen(0,'127.0.0.1',resolve));
  const port=(fixture.address() as net.AddressInfo).port;
  const connect=net.connect;
  const attempts:string[]=[];
  // Capture the requested destination, then connect only to our loopback fixture.
  t.mock.method(net,'connect',(options:net.TcpNetConnectOpts)=>{
    attempts.push(options.host+':'+options.port);
    return connect({host:'127.0.0.1',port});
  });
  const client=new CommunicationsConnection({endpoint:'http://10.12.13.14:45678/prefix/',projectId:'test'},()=> 'fixture');
  t.after(()=>{client.close();fixture.closeAllConnections();fixture.close();});
  await client.check();
  await client.metadata('/file');
  await client.request('/action','POST',{value:true});
  await assert.rejects(client.request('/redirect'));
  assert.ok(attempts.length>0);
  assert.deepEqual([...new Set(attempts)],['10.12.13.14:45678']);
  assert.deepEqual(calls,['GET /prefix/health','HEAD /prefix/file','POST /prefix/action','GET /prefix/redirect']);
});
