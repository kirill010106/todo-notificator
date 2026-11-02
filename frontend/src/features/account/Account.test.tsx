import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { AccountPage } from "./Account";

vi.mock("../../app/context", () => ({ useApp: () => ({
  data: { user: { id: 1, email: "test@example.com", timezone: "UTC" } },
  refresh: vi.fn(), notify: vi.fn(),
}) }));
vi.mock("./IdentitySettings", () => ({ IdentitySettings: () => null }));

it("activates, persists and disables the secret sound", () => {
  const mount = () => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><AccountPage /></MemoryRouter></QueryClientProvider>);
  const view = mount();
  for (let i = 0; i < 5; i++) fireEvent.click(screen.getByRole("button", { name: "Звуки" }));
  fireEvent.change(screen.getByLabelText("Секретный код"), { target: { value: "wrong" } });
  fireEvent.click(screen.getByRole("button", { name: "Активировать" }));
  expect(screen.queryByLabelText("Секретный звук")).toBeNull();
  fireEvent.change(screen.getByLabelText("Секретный код"), { target: { value: "minecraft" } });
  fireEvent.click(screen.getByRole("button", { name: "Активировать" }));
  expect(screen.getByLabelText("Секретный звук")).toBeChecked();
  view.unmount();
  mount();
  expect(screen.getByLabelText("Секретный звук")).toBeChecked();
  fireEvent.click(screen.getByLabelText("Секретный звук"));
  expect(localStorage.getItem("todo:secret-sound:1")).toBeNull();
});
