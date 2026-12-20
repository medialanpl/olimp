import { useTranslations } from "use-intl";
import { type CharacterId, characterOf } from "@/lib/characters";
import { cn } from "@/lib/utils";

// The same sizes as Avatar from ui; the render fills its square, so the tile is rounded here.
const SIZE = { sm: "size-6", default: "size-8", lg: "size-10" } as const;

// `resting`: the workspace is paused or closed. As in Cezar the face goes grey and a pause badge
// sits on its corner, so colour is never the only cue.
export function CharacterAvatar({
    id,
    size = "default",
    resting = false,
    className,
}: {
    id: CharacterId | (string & {}) | null | undefined;
    size?: keyof typeof SIZE;
    resting?: boolean;
    className?: string;
}) {
    const t = useTranslations("web");
    const character = characterOf(id);
    const face = (
        <img
            data-slot="character-avatar"
            src={character.src}
            alt={t(`characters.${character.id}.name`)}
            width={256}
            height={256}
            draggable={false}
            className={cn(
                "shrink-0 select-none rounded-[22%] object-cover",
                SIZE[size],
                resting && "size-full opacity-50 grayscale",
                !resting && className,
            )}
        />
    );
    if (!resting) return face;
    return (
        <span
            data-slot="character-avatar-resting"
            className={cn("relative inline-flex shrink-0", SIZE[size], className)}
        >
            {face}
            <span
                aria-hidden
                className="absolute -right-0.5 -bottom-0.5 flex size-[45%] min-h-2.5 min-w-2.5 items-center justify-center gap-[12%] rounded-full border-2 border-sidebar bg-muted text-muted-foreground"
            >
                <span className="h-[40%] w-[14%] rounded-[1px] bg-current" />
                <span className="h-[40%] w-[14%] rounded-[1px] bg-current" />
            </span>
        </span>
    );
}
