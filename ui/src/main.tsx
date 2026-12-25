import React from "react";
import ReactDOM from "react-dom/client";
import { Toaster } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { App } from "./App";
import "./index.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <TooltipProvider delay={280}>
      <App />
      <Toaster
        position="bottom-right"
        toastOptions={{
          className:
            "!rounded-xl !border !border-border !bg-popover !text-popover-foreground !text-xs !font-medium !shadow-lg",
        }}
      />
    </TooltipProvider>
  </React.StrictMode>
);
