import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { PricingPage } from "./MarketingPages";

afterEach(() => vi.restoreAllMocks());

it("opens the Premium instructions from the landing page link", () => {
  const scroll = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
  render(<MemoryRouter initialEntries={["/pricing#connect-premium"]}><PricingPage /></MemoryRouter>);
  expect(screen.getByRole("heading", { name: "Как подключить Premium" })).toBeInTheDocument();
  expect(scroll).toHaveBeenCalledOnce();
  delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});
