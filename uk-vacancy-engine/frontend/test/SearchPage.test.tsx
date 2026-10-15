import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { App } from "../src/App";
import { makeVacancy, metaRoutes, mockApi } from "./fixtures";

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );

const page = (data: unknown[], total = data.length) => ({
  body: { data, pagination: { page: 1, pageSize: 20, total, totalPages: Math.ceil(total / 20) } },
});

describe("SearchPage", () => {
  it("lists vacancies with clear sample labels", async () => {
    mockApi({ ...metaRoutes, "/api/v1/vacancies": () => page([makeVacancy()], 1) });
    renderAt("/");
    expect(await screen.findByRole("link", { name: "Registered Nurse" })).toHaveAttribute(
      "href",
      "/jobs/11111111-1111-1111-1111-111111111111",
    );
    expect(screen.getByText("1 vacancy found")).toBeInTheDocument();
    expect(screen.getByText("Sample – not a real job")).toBeInTheDocument();
    expect(screen.getByText(/fictional sample vacancies/i)).toBeInTheDocument();
    expect(screen.getByText("£28,407 – £34,581 per year")).toBeInTheDocument();
  });

  it("sends keyword and filter choices to the API", async () => {
    const calls = mockApi({ ...metaRoutes, "/api/v1/vacancies": () => page([], 0) });
    renderAt("/");
    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox"), "nurse");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(calls.some((u) => u.pathname === "/api/v1/vacancies" && u.searchParams.get("q") === "nurse")).toBe(true));

    await screen.findByRole("option", { name: "Healthcare (1)" });
    await user.selectOptions(screen.getByLabelText("Department"), "healthcare");
    await waitFor(() => {
      const last = calls.filter((u) => u.pathname === "/api/v1/vacancies").at(-1)!;
      expect(last.searchParams.get("department")).toBe("healthcare");
      expect(last.searchParams.get("q")).toBe("nurse");
    });
    expect(await screen.findByText(/No vacancies match/)).toBeInTheDocument();
  });

  it("reads initial filters from the URL", async () => {
    const calls = mockApi({ ...metaRoutes, "/api/v1/vacancies": () => page([], 0) });
    renderAt("/?region=london&salaryMin=40000");
    await waitFor(() => {
      const call = calls.find((u) => u.pathname === "/api/v1/vacancies")!;
      expect(call.searchParams.get("region")).toBe("london");
      expect(call.searchParams.get("salaryMin")).toBe("40000");
    });
  });

  it("shows an error when the API fails", async () => {
    mockApi({ ...metaRoutes, "/api/v1/vacancies": () => ({ status: 400, body: { error: { message: "Invalid query parameters" } } }) });
    renderAt("/");
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid query parameters");
  });
});

describe("VacancyPage", () => {
  it("shows details, source attribution and the application link", async () => {
    const v = makeVacancy({ description: "SAMPLE VACANCY: fictional.\n\nSecond paragraph." });
    mockApi({ [`/api/v1/vacancies/${v.id}`]: () => ({ body: { data: v } }) });
    renderAt(`/jobs/${v.id}`);
    expect(await screen.findByRole("heading", { name: "Registered Nurse" })).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent(/fictional sample vacancy/i);
    expect(screen.getByText("Second paragraph.")).toBeInTheDocument();
    const apply = screen.getByRole("link", { name: "Open sample application link" });
    expect(apply).toHaveAttribute("href", v.applyUrl);
    expect(apply).toHaveAttribute("rel", "noopener noreferrer nofollow");
    expect(screen.getByText(/Source: Sample data \(fictional\)/)).toBeInTheDocument();
  });

  it("renders descriptions as text, not HTML", async () => {
    const v = makeVacancy({ isSample: false, description: "<img src=x onerror=alert(1)>" });
    mockApi({ [`/api/v1/vacancies/${v.id}`]: () => ({ body: { data: v } }) });
    const { container } = renderAt(`/jobs/${v.id}`);
    expect(await screen.findByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("link", { name: "Apply on source website" })).toBeInTheDocument();
  });

  it("hides the apply button for closed vacancies", async () => {
    const v = makeVacancy({ expiresAt: new Date(Date.now() - 86_400_000).toISOString() });
    mockApi({ [`/api/v1/vacancies/${v.id}`]: () => ({ body: { data: v } }) });
    renderAt(`/jobs/${v.id}`);
    expect(await screen.findByText("This vacancy has closed.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /apply/i })).toBeNull();
  });

  it("shows a not-found message for unknown ids", async () => {
    mockApi({});
    renderAt("/jobs/does-not-exist");
    expect(await screen.findByRole("alert")).toHaveTextContent("This vacancy could not be found.");
  });
});
