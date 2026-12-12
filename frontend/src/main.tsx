import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "./polyfills";
import "./styles.css";
import { chooseDesk } from "./lib/deployment";

// The desk is chosen before the app loads, because screens read it as they start.
const root = createRoot(document.getElementById("root") as HTMLElement);
void chooseDesk()
  .catch(() => undefined)
  .then(() => import("./App"))
  .then(({ App }) => root.render(<StrictMode><App /></StrictMode>));
