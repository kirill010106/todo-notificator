import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { Landing } from "./Landing";

describe("публичная главная", () => {
  it("показывает условия тарифов и ведёт к подробностям", () => {
    render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("heading", { name: /Задачи на день/ }),
    ).toBeInTheDocument();
    const free = screen
      .getByRole("heading", { name: "Бесплатный" })
      .closest("article")!;
    expect(within(free).getByText("До 3 категорий")).toBeInTheDocument();
    expect(
      within(free).getByText("До 2 напоминаний на задачу"),
    ).toBeInTheDocument();
    expect(
      within(free).getByText("История: до 5 последних событий"),
    ).toBeInTheDocument();
    const premium = screen
      .getByRole("heading", { name: "Premium" })
      .closest("article")!;
    expect(within(premium).getByText(/49 ₽/)).toBeInTheDocument();
    expect(
      within(premium).getByRole("link", { name: "Как подключить Premium" }),
    ).toHaveAttribute("href", "/pricing#connect-premium");
    expect(
      screen.getByRole("navigation", { name: "Основная навигация" }),
    ).toHaveTextContent("Возможности");
  });
});
