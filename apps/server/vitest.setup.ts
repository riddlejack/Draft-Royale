import http from "node:http";
import net from "node:net";

// Each request in these tests gets its own server on a free port, on every address. The system may choose a number that another
// program on this computer already uses on 127.0.0.1, and that program would then answer, so the tests connect over IPv6.
class OwnServerAgent extends http.Agent {
  override createConnection(options: net.TcpNetConnectOpts, connected?: () => void) { return net.createConnection({ ...options, host: options.host === "127.0.0.1" ? "::1" : options.host }, connected); }
}
http.globalAgent = new OwnServerAgent({ keepAlive: false });
