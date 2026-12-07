/** Keep injected RPC replies outside the host's ordered binary chunk sequences.
 * Inserting JSON while a large image is arriving corrupts the transport itself,
 * rather than simulating the intended read failure. Forward real frames intact.
 */
export function forwardWithRpcFaults(socket, server) {
  let chunking = false;
  const pending = [];
  server.onMessage(frame => {
    socket.send(frame);
    if (Buffer.isBuffer(frame) && frame.length > 4 && frame[0] === 0x31 && frame[1] === 1) {
      chunking = (frame[3] & 2) === 0;
      if (!chunking) for (const reply of pending.splice(0)) socket.send(reply);
    }
  });
  return reply => { if (chunking) pending.push(reply); else socket.send(reply); };
}
