import { connect } from "node:net";

import { ToolError } from "../errors.ts";

/** Sends one line to a port on this machine and reads the one-line answer. */
export function exchange(port: number, line: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let received = "";
    function answered() {
      const end = received.indexOf("\n");
      if (end >= 0) resolve(received.slice(0, end));
      else
        reject(
          new ToolError(
            "the app closed the connection without answering; is it still running?",
            "app",
          ),
        );
    }
    function failed(error: NodeJS.ErrnoException) {
      reject(
        error.code === "ECONNREFUSED"
          ? new ToolError(
              `no debug app answers on port ${port}: start it on the Mac or a simulator (pass --android for a device), or type {"call":"tscore.state"} into tscore dev --core`,
              "app",
            )
          : error,
      );
    }
    const socket = connect({ host: "127.0.0.1", port }, () => void socket.write(line));
    socket.setTimeout(15000, () =>
      socket.destroy(
        new ToolError("the app hasn't answered in 15 s; is it in the background?", "app"),
      ),
    );
    socket.setEncoding("utf8");
    socket.on("data", (data: string) => void (received += data));
    socket.on("close", answered);
    socket.on("error", failed);
  });
}
