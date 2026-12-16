import { useEffect } from "react";
import "./index.css";
import App from "./App";

export default function WebmailRoot() {
  useEffect(() => {
    document.title = "Mailbox";
  }, []);
  return <App />;
}
