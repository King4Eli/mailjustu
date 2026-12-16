import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";

// Each app imports its own stylesheet, so lazy loading also keeps the
// webmail's Tailwind and the admin's CSS from ever sharing a page.
// Switching between them is a full navigation (plain <a href>).
const WebmailApp = lazy(() => import("./webmail/WebmailRoot"));
const AdminApp = lazy(() => import("./admin/AdminApp"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <Suspense fallback={null}>
        <Routes>
          <Route path="/webmail/*" element={<WebmailApp />} />
          <Route path="/admin/*" element={<AdminApp />} />
          <Route path="*" element={<Navigate to="/webmail" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  </StrictMode>,
);
