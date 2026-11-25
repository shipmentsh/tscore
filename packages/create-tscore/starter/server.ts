// A WebSocket the hello app listens to: it says the time every two seconds and repeats what anyone sends.
import { WebSocketServer } from "ws";

const server = new WebSocketServer({ port: 3600 });
const everyone = (text: string) => server.clients.forEach((socket) => socket.send(text));

server.on("connection", (socket) =>
  socket.on("message", (data, binary) => binary || everyone((data as Buffer).toString())),
);
setInterval(() => everyone(`It's ${new Date().toLocaleTimeString()}`), 2000);
console.log("ws://localhost:3600");
