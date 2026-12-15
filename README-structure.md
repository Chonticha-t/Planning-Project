🚀 React TypeScript Template
> Enterprise-grade React + TypeScript starter template with Vite, TailwindCSS, MUI, DaisyUI, PWA, and ESLint.
> 
> 
> Designed for internal **SmartFactory Frontend** projects.
> 
---
📂 Project Structure
```bash
Frontend-planning/
├── src/
│   ├── assets/         # Images and icons
│   ├── components/     # UI components shared by several pages
│   ├── context/        # Global state (AuthContext)
│   ├── Layout/         # Side drawer menu and top app bar
│   ├── pages/          # One folder per page (see below)
│   ├── routes/         # Routes and drawer menu (config.tsx)
│   ├── styles/         # Global CSS (index.css, Swal_custom.css)
│   ├── utils/          # Shared helpers (apiConfig, themeUtils, excel/)
│   ├── App.tsx
│   └── main.tsx        # App entry point
├── public/             # Static assets served as-is (favicon)
├── package.json        # Dependencies & scripts
├── tsconfig.json       # TypeScript config
└── vite.config.ts      # Vite config

# Every page has the same layout:
src/pages/<Page>/
├── components/         # UI pieces used only by this page
├── hooks/              # API calls and state (hooks/api.ts)
├── main/<Page>.tsx     # Page entry
├── utils/              # Pure logic, each file next to its *.test.ts
├── types.ts            # Types for this page
└── *.css               # Page-only styles (some pages)

```
---
📦 Tech Stack
React 19 + TypeScript
Vite → fast dev server & build tool
TailwindCSS 4 + DaisyUI → modern UI styling & themes
MUI + MUI X DataGrid → enterprise-grade components
Lucide React & MUI Icons → icon set
Axios → API client
SweetAlert2 → alerts & modals
PWA Support → offline ready
ESLint + TypeScript ESLint → code linting
---
🛠️ Installation
```bash
# 1. Clone project
git clone ssh://git@10.17.66.122:/data/git/smartfactory-frontend.d/Template/React-Typescript-Template.git
cd React-Typescript-Template

# 2. Install dependencies
npm install

# 3. Run development server
npm run dev

```
App will be running at 👉 http://localhost:5173/
---
📜 Scripts
Command	Description
`npm run dev`	Start Vite dev server
`npm run build`	Build production bundle (`dist/`)
`npm run preview`	Preview production build
`npm run lint`	Run ESLint for code checking
---
🎨 Theming
ใช้ TailwindCSS + DaisyUI theme system
ค่า color ผูกกับ `var(--color-*)`
สามารถเพิ่ม custom themes ได้ใน `tailwind.config.ts`
Example (DaisyUI theme switcher):
```tsx
import { useTheme } from "next-themes";

export default function ThemeSwitcher() {
  const { theme, setTheme } = useTheme();
  return (
    <button onClick={() => setTheme(theme === "light" ? "dark" : "light")}>
      Switch Theme
    </button>
  );
}

```
---
📊 Data Grid (MUI X)
ใช้ `@mui/x-data-grid` สำหรับตาราง enterprise-grade
```tsx
import { DataGrid } from "@mui/x-data-grid";

const rows = [{ id: 1, col1: "Hello", col2: "World" }];
const columns = [
  { field: "col1", headerName: "Column 1", width: 150 },
  { field: "col2", headerName: "Column 2", width: 150 },
];

export default function ExampleTable() {
  return <DataGrid rows={rows} columns={columns} autoHeight />;
}

```
---
📱 PWA Support
ใช้ `vite-plugin-pwa`
รองรับ offline caching, manifest, service worker
Config อยู่ที่ `vite.config.ts`
---
✅ Coding Standards
ใช้ ESLint + TypeScript ESLint
ใช้ `typescript --strict`
Recommend VSCode extensions:
ESLint
Prettier
TailwindCSS IntelliSense
---
📌 Recommended Workflow
สร้าง branch ใหม่ จาก `main` สำหรับ feature/bugfix
Commit message ตาม convention เช่น `feat: add login form`
ใช้ `npm run lint` ก่อน push code
Pull Request → Review → Merge
---
📝 License
Internal use only – SmartFactory Development Team