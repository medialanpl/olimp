import {
    BellIcon,
    BrainIcon,
    FolderGit2Icon,
    OctagonXIcon,
    PauseIcon,
    PlayIcon,
    RefreshCwIcon,
    ReplyIcon,
    SettingsIcon,
    Trash2Icon,
    UserRoundIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { DeleteManagerDialog } from "@/components/manager/actions";
import { FormError, Loading } from "@/components/page";
import { MemoryEditor } from "@/components/spaces/aside";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useChatActions, useSpaceMemory, useUpdateSpace } from "@/lib/space-queries";
import { isResting, managerSettingsPath } from "@/lib/spaces";
import type { SpaceView } from "@/lib/types";
import { cn } from "@/lib/utils";

function MenuRow({
    icon,
    danger,
    disabled,
    onClick,
    children,
}: {
    icon: ReactNode;
    danger?: boolean;
    disabled?: boolean;
    onClick: () => void;
    children: ReactNode;
}) {
    return (
        <button
            type="button"
            disabled={disabled}
            onClick={onClick}
            className={cn(
                "flex min-h-8 w-full items-center gap-1.5 rounded-md px-1.5 text-left text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 pointer-coarse:min-h-11 [&_svg]:size-3.5 [&_svg]:shrink-0",
                danger ? "text-destructive" : "text-muted-foreground hover:text-foreground",
            )}
        >
            {icon}
            <span className="flex-1">{children}</span>
        </button>
    );
}

function SwitchRow({
    icon,
    label,
    hint,
    checked,
    disabled,
    onChange,
}: {
    icon: ReactNode;
    label: string;
    hint: string;
    checked: boolean;
    disabled?: boolean;
    onChange: (on: boolean) => void;
}) {
    return (
        // biome-ignore lint/a11y/noLabelWithoutControl: the switch inside is the control.
        <label
            title={hint}
            className="flex min-h-8 w-full items-center gap-1.5 px-1.5 text-sm text-muted-foreground pointer-coarse:min-h-11 [&_svg]:size-3.5 [&_svg]:shrink-0"
        >
            {icon}
            <span className="flex-1">{label}</span>
            <Switch
                aria-label={label}
                checked={checked}
                disabled={disabled}
                onCheckedChange={onChange}
            />
        </label>
    );
}

// A manager's memory, as Cezar's Memory… dialog: what it keeps in mind in every turn.
function MemoryDialog({
    manager,
    open,
    onOpenChange,
}: {
    manager: Pick<SpaceView, "id" | "name">;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const t = useTranslations("web");
    const memory = useSpaceMemory(manager.id);
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t("manager.memory.title", { name: manager.name })}</DialogTitle>
                    <DialogDescription>{t("manager.memory.description")}</DialogDescription>
                </DialogHeader>
                <DialogBody>
                    {memory.list.isPending ? (
                        <Loading className="space-y-2">
                            <Skeleton className="h-4 w-40" />
                            <Skeleton className="h-4 w-56" />
                        </Loading>
                    ) : (
                        <MemoryEditor
                            entries={memory.list.data ?? []}
                            memory={memory}
                            open
                            empty={t("manager.memory.empty")}
                            frame={(action, body) => (
                                <div className="space-y-3">
                                    {action}
                                    {body}
                                </div>
                            )}
                        />
                    )}
                    <FormError error={memory.list.error} />
                </DialogBody>
            </DialogContent>
        </Dialog>
    );
}

// The gear of a manager's chat, as Cezar's: its projects and agent (in its settings), the
// switches that save at once, then its persona, memory, a look now, deactivating and deleting.
export function ManagerGear({ manager }: { manager: SpaceView }) {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const update = useUpdateSpace(manager.id);
    const { check } = useChatActions(manager.id);
    const [open, setOpen] = useState(false);
    const [dialog, setDialog] = useState<"memory" | "delete" | null>(null);
    const resting = isResting(manager);
    const settings = (hash = "") => {
        setOpen(false);
        void navigate(`${managerSettingsPath(manager.id)}${hash}`);
    };
    const openDialog = (next: "memory" | "delete") => {
        setOpen(false);
        setDialog(next);
    };
    return (
        <>
            <Popover open={open} onOpenChange={setOpen}>
                <PopoverTrigger asChild>
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("manager.gear.label")}
                        className="shrink-0 max-md:size-11"
                    >
                        <SettingsIcon className="size-5" />
                    </Button>
                </PopoverTrigger>
                <PopoverContent
                    align="end"
                    className="flex w-64 flex-col items-stretch gap-0.5 p-2"
                >
                    <MenuRow icon={<FolderGit2Icon />} onClick={() => settings("#projects")}>
                        {t("manager.gear.projects", { count: manager.projects.length })}
                    </MenuRow>
                    <MenuRow icon={<UserRoundIcon />} onClick={() => settings("#agent")}>
                        {t("manager.gear.agent")}
                    </MenuRow>
                    <SwitchRow
                        icon={<BellIcon />}
                        label={t("manager.gear.notify")}
                        hint={t("spaces.settings.notifyHint")}
                        checked={manager.notify !== "off"}
                        disabled={update.isPending}
                        onChange={(on) => update.mutate({ notify: on ? "decisions" : "off" })}
                    />
                    <SwitchRow
                        icon={<ReplyIcon />}
                        label={t("manager.gear.followUp")}
                        hint={t("spaces.settings.followUpHint")}
                        checked={manager.followUp}
                        disabled={update.isPending}
                        onChange={(followUp) => update.mutate({ followUp })}
                    />
                    <SwitchRow
                        icon={<OctagonXIcon />}
                        label={t("manager.gear.cancelAny")}
                        hint={t("spaces.settings.cancelAnyHint")}
                        checked={manager.cancelAny}
                        disabled={update.isPending}
                        onChange={(cancelAny) => update.mutate({ cancelAny })}
                    />
                    <Separator className="my-1.5" />
                    <MenuRow icon={<SettingsIcon />} onClick={() => settings()}>
                        {t("manager.gear.settings")}
                    </MenuRow>
                    <MenuRow icon={<BrainIcon />} onClick={() => openDialog("memory")}>
                        {manager.memory
                            ? t("manager.gear.memoryCount", { count: manager.memory })
                            : t("manager.gear.memory")}
                    </MenuRow>
                    <MenuRow
                        icon={<RefreshCwIcon />}
                        disabled={resting || check.isPending || manager.turn?.kind === "check"}
                        onClick={() => {
                            setOpen(false);
                            check.mutate();
                        }}
                    >
                        {t("spaces.chat.checkNow")}
                    </MenuRow>
                    <MenuRow
                        icon={resting ? <PlayIcon /> : <PauseIcon />}
                        disabled={update.isPending}
                        onClick={() => update.mutate({ state: resting ? "active" : "paused" })}
                    >
                        {t(resting ? "manager.activity.reactivate" : "manager.activity.deactivate")}
                    </MenuRow>
                    <MenuRow icon={<Trash2Icon />} danger onClick={() => openDialog("delete")}>
                        {t("manager.delete.menu")}
                    </MenuRow>
                    <FormError error={update.error ?? check.error} />
                </PopoverContent>
            </Popover>
            <MemoryDialog
                manager={manager}
                open={dialog === "memory"}
                onOpenChange={(next) => setDialog(next ? "memory" : null)}
            />
            <DeleteManagerDialog
                manager={manager}
                open={dialog === "delete"}
                onOpenChange={(next) => setDialog(next ? "delete" : null)}
            />
        </>
    );
}
