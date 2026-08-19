/**
 * CSS 副作用导入的环境类型声明。Vite 在构建时处理 `import './ui.css'`，
 * 这里只需要让 tsc --noEmit 认识这个模块存在。
 */
declare module '*.css'
