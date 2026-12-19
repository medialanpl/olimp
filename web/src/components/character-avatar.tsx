import { useTranslations } from "use-intl";
import { type CharacterId, characterOf } from "@/lib/characters";
import { cn } from "@/lib/utils";

// The same sizes as Avatar from ui; the rounded tile is part of the drawing, so no frame here.
const SIZE = { sm: "size-6", default: "size-8", lg: "size-10" } as const;

export function CharacterAvatar({
    id,
    size = "default",
    className,
}: {
    id: CharacterId | (string & {}) | null | undefined;
    size?: keyof typeof SIZE;
    className?: string;
}) {
    const t = useTranslations("web");
    const character = characterOf(id);
    return (
        <img
            data-slot="character-avatar"
            src={character.src}
            alt={t(`characters.${character.id}.name`)}
            width={96}
            height={96}
            draggable={false}
            className={cn("shrink-0 select-none", SIZE[size], className)}
        />
    );
}
