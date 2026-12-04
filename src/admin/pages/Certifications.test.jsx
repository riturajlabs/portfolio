import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import { ToastProvider } from "../components/Toast.jsx";
import Certifications from "./Certifications.jsx";

vi.mock("../api/client.js", () => {
  class ApiError extends Error {
    constructor(status, payload) {
      super(payload?.message || `Request failed with status ${status}.`);
      this.name = "ApiError";
      this.status = status;
      this.code = payload?.code;
      this.fields = payload?.fields || [];
    }
  }

  return {
    ApiError,
    fieldErrorMap: (error) =>
      Object.fromEntries(
        (error?.fields || []).map((field) => [field.field, field.message]),
      ),
    del: vi.fn(),
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
  };
});

import { del, get, post, put } from "../api/client.js";

function renderCertifications() {
  return render(
    <ToastProvider>
      <Certifications />
    </ToastProvider>,
  );
}

async function replaceField(user, label, value) {
  const field = await screen.findByLabelText(label);
  await user.click(field);
  await user.clear(field);
  await user.paste(value);
}

beforeEach(() => {
  vi.resetAllMocks();
  get.mockResolvedValue([]);
});

it("saves a canonical credential URL", async () => {
  const user = userEvent.setup();

  renderCertifications();
  await replaceField(user, /^Title/, "AWS Certified");
  await replaceField(user, /^Issuer/, "Amazon");
  await replaceField(user, "Credential URL", "HTTPS://CREDENTIAL.EXAMPLE");
  await user.click(screen.getByRole("button", { name: "Add certification" }));

  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(post.mock.calls[0][0]).toBe("/certifications");
  expect(post.mock.calls[0][1]).toMatchObject({
    title: "AWS Certified",
    issuer: "Amazon",
    credential_url: "https://credential.example/",
  });
});

it("does not save an invalid credential URL", async () => {
  const user = userEvent.setup();

  renderCertifications();
  await replaceField(user, /^Title/, "AWS Certified");
  await replaceField(user, /^Issuer/, "Amazon");
  await replaceField(user, "Credential URL", "https://user:pass@example.com/cert");
  await user.click(screen.getByRole("button", { name: "Add certification" }));

  expect(post).not.toHaveBeenCalled();
  expect(put).not.toHaveBeenCalled();
  expect(del).not.toHaveBeenCalled();
  expect(await screen.findByText("Must be a full http(s) URL.")).toBeInTheDocument();
});

it("serializes a bare # credential URL to the backend empty value", async () => {
  const user = userEvent.setup();

  renderCertifications();
  await replaceField(user, /^Title/, "AWS Certified");
  await replaceField(user, /^Issuer/, "Amazon");
  await replaceField(user, "Credential URL", "#");
  await user.click(screen.getByRole("button", { name: "Add certification" }));

  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(post.mock.calls[0][1]).toMatchObject({ credential_url: null });
  expect(JSON.stringify(post.mock.calls[0][1])).not.toContain("#");
});

it("sends null for an empty optional credential URL", async () => {
  const user = userEvent.setup();

  renderCertifications();
  await replaceField(user, /^Title/, "AWS Certified");
  await replaceField(user, /^Issuer/, "Amazon");
  await user.click(screen.getByRole("button", { name: "Add certification" }));

  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(post.mock.calls[0][1]).toMatchObject({ credential_url: null });
});
