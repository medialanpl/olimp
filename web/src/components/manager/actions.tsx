import { Trash2Icon } from "lucide-react";
import { useLocation, useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { FormError } from "@/components/page";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { useDeleteSpace } from "@/lib/space-queries";
import { MANAGER_HOME, managerIdOf } from "@/lib/spaces";
import type { SpaceView } from "@/lib/types";

// Delete a manager, as Cezar's: its chat is gone for good, the tasks it started stay. From its own
// pages the panel goes on to the next manager.
export function DeleteManagerDialog({
    manager,
    open,
    onOpenChange,
}: {
    manager: Pick<SpaceView, "id" | "name">;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const t = useTranslations("web");
    const remove = useDeleteSpace();
    const navigate = useNavigate();
    const { pathname } = useLocation();
    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (!next) remove.reset();
                onOpenChange(next);
            }}
        >
            <DialogContent>
                <DialogHeader>
                    <DialogTitle className="wrap-anywhere">
                        {t("manager.delete.title", { name: manager.name })}
                    </DialogTitle>
                    <DialogDescription>{t("manager.delete.description")}</DialogDescription>
                </DialogHeader>
                <FormError error={remove.error} />
                <DialogFooter>
                    <Button variant="outline" onClick={() => onOpenChange(false)}>
                        {t("common.cancel")}
                    </Button>
                    <Button
                        variant="destructive"
                        disabled={remove.isPending}
                        onClick={() =>
                            remove.mutate(manager.id, {
                                onSuccess: () => {
                                    onOpenChange(false);
                                    if (managerIdOf(pathname) === manager.id)
                                        void navigate(MANAGER_HOME, { replace: true });
                                },
                            })
                        }
                    >
                        {remove.isPending ? <Spinner /> : <Trash2Icon />}
                        {t("manager.delete.confirm")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
