import { Link, Route, Routes } from "react-router-dom";
import { SearchPage } from "./pages/SearchPage";
import { VacancyPage } from "./pages/VacancyPage";

export function App() {
  return (
    <>
      <header className="site-header">
        <Link to="/" className="brand">UK Vacancy Engine</Link>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<SearchPage />} />
          <Route path="/jobs/:id" element={<VacancyPage />} />
          <Route path="*" element={<p>Page not found. <Link to="/">Go to search</Link></p>} />
        </Routes>
      </main>
    </>
  );
}
