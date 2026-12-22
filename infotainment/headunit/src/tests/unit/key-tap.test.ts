import { toast } from "sonner";
import { showKeyTap } from "@/services/bridge";

jest.mock("sonner", () => ({ toast: { success: jest.fn(), warning: jest.fn() } }));

test("a tap confirms a usable key and refuses a phone, in one toast that replaces itself", () => {
    showKeyTap({ t_us: 1, usable: true });
    showKeyTap({ t_us: 2, usable: false });
    expect(toast.success).toHaveBeenCalledWith("Key read", expect.objectContaining({ id: "key-tap" }));
    expect(toast.warning).toHaveBeenCalledWith("This key can't be used", expect.objectContaining({ id: "key-tap" }));
});
