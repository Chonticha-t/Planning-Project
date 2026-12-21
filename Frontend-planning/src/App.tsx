import { useState, useEffect, useMemo } from "react";
import { flushSync } from "react-dom";
import { BrowserRouter } from "react-router-dom";
import { ThemeProvider } from "next-themes";
import { Toaster } from "react-hot-toast";

import {
  ThemeProvider as ThemeProvider_mui,
  createTheme,
} from "@mui/material/styles";
import { getThemeColors, observeThemeChanges, type ThemeColors } from "./utils/themeUtils";
import AppRoutes from "@/routes/AppRoutes";
import { ConfirmProvider } from "@/components/ConfirmDialog";
import { AuthProvider } from "@/context/AuthContext";
import DevelopmentWatermark from "@/components/DevelopmentWatermark";
import ErrorBoundary from "@/components/ErrorBoundary";

function App() {
  const [themeColors, setThemeColors] = useState<ThemeColors>(() => getThemeColors());

  useEffect(() => {
    // Sync after next-themes' child effect applies the saved/resolved data-theme
    // (before this effect runs, <html data-theme="system"> falls back to calm-day).
    setThemeColors(getThemeColors());
    // flushSync: ให้ MUI อัปเดตสีในเฟรมเดียวกับที่ daisyUI เปลี่ยน data-theme
    // ไม่งั้นจะมี 1 เฟรมที่ MUI ยังเป็นสีธีมเก่า → เห็นเป็นกระพริบ
    const ob = observeThemeChanges(() =>
      flushSync(() => setThemeColors(getThemeColors()))
    );
    return () => ob.disconnect();
  }, []);

  const theme = useMemo(() => createTheme({
    breakpoints: { values: { xs: 375, sm: 534, md: 640, lg: 1072, xl: 1520 } },
    typography: { fontFamily: "'Inter Variable', 'sans-serif'" },
    palette: {
      primary: { main: themeColors["primary"] || "#007bff" },
      secondary: { main: themeColors["secondary"] || "#6c757d" },
      error: { main: themeColors["error"] || "#dc3545" },
      warning: { main: themeColors["warning"] || "#ffc107" },
      info: { main: themeColors["info"] || "#17a2b8" },
      success: { main: themeColors["success"] || "#28a745" },
      background: {
        default: themeColors["base-100"] || "#ffffff",
        paper: themeColors["base-100"] || "#f5f5f5",
      },
      text: {
        primary: themeColors["base-content"] || "#212529",
        secondary: themeColors["base-content"] || "#212529",
      },
    },
    components: {
      MuiPaper: {
        styleOverrides: {
          root: {
            border: `1px solid ${themeColors["base-300"] || "#e5e7eb"}`,
          },
        },
      },
      MuiSvgIcon: {
        styleOverrides: {
          root: { color: themeColors["primary"] || "inherit" },
        },
      },
    },
  }), [themeColors]);

  return (
    <ThemeProvider_mui theme={theme}>
      <ThemeProvider disableTransitionOnChange>
        <BrowserRouter>
          <ConfirmProvider>
            <AuthProvider>
              <ErrorBoundary>
                <AppRoutes />
              </ErrorBoundary>
              <DevelopmentWatermark />
            </AuthProvider>
          </ConfirmProvider>
          <Toaster
            position="top-center"
            containerStyle={{ zIndex: 99999, top: 20 }}
            toastOptions={{
              duration: 3500,
              className: "border border-base-300 shadow-lg bg-base-100 text-base-content cursor-pointer",
              style: {
                borderRadius: "12px",
                background: "var(--color-base-100)",
                color: "var(--color-base-content)",
                padding: "10px 14px",
                fontSize: "14px",
              },
            }}
          />
        </BrowserRouter>
      </ThemeProvider>
    </ThemeProvider_mui>
  );
}

export default App;
