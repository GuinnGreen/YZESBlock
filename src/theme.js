// Palette A: pistachio and cream, pastel fills with dark block labels;
// secondary/tertiary colours distinguish input sockets and block boundaries.
export const palette = {
  motion: ["#b7cee4", "#a5bfd8", "#7e9fbe"],
  looks: ["#cfc1de", "#bdaeD0", "#9b84b3"],
  sounds: ["#e5c2cd", "#d8adbb", "#b98a9a"],
  event: ["#e8daa2", "#d9c78d", "#af9b60"],
  control: ["#e6c5a6", "#d8b18e", "#b58b65"],
  sensing: ["#b9dad3", "#a4cac2", "#7ba99f"],
  operators: ["#cbdcb3", "#bace9f", "#91ac74"],
  data: ["#e8beb0", "#d9a895", "#b58270"],
  data_lists: ["#dec8b7", "#cdb49f", "#aa8d74"],
  more: ["#ddbcd3", "#cba7bf", "#ab809b"],
  pen: ["#b5d9c2", "#9fc9ae", "#76a68a"],
  classroom5016: ["#bcd3ba", "#a9c3a7", "#809f7d"],
  quno: ["#bcd3ba", "#a9c3a7", "#809f7d"],
  classroomAI: ["#cec9e6", "#bcb5d6", "#958bb4"],
};

export function applyBlockTheme(blocks, runtime) {
  if (blocks) {
    const showFlyout = blocks.Flyout.prototype.show;
    blocks.Flyout.prototype.show = function (items) {
      return showFlyout.call(
        this,
        items.map((item) => {
          if (
            item?.tagName?.toUpperCase() !== "SEP" ||
            Number(item.getAttribute("gap")) <= 24
          )
            return item;
          const separator = item.cloneNode(true);
          separator.setAttribute("gap", "24");
          return separator;
        }),
      );
    };
    const colours = {};
    for (const [key, [primary, secondary, tertiary]] of Object.entries(palette)) {
      if (blocks.Colours?.[key]) colours[key] = { primary, secondary, tertiary };
    }
    blocks.Colours?.overrideColours?.(colours);
    const jsonInit = blocks.Block.prototype.jsonInit;
    blocks.Block.prototype.jsonInit = function (definition) {
      const colour = palette[this.type.split("_")[0]];
      return jsonInit.call(
        this,
        colour
          ? {
              ...definition,
              colour: colour[0],
              colourSecondary: colour[1],
              colourTertiary: colour[2],
            }
          : definition,
      );
    };
  }

  if (typeof document !== "undefined" && !document.getElementById("yzes-category-palette")) {
    const aliases = {
      sounds: "sound",
      event: "events",
      data: "variables",
      more: "myBlocks",
    };
    const style = document.createElement("style");
    style.id = "yzes-category-palette";
    style.textContent = Object.entries(palette)
      .map(
        ([id, colour]) =>
          `.scratchCategoryId-${aliases[id] || id} .scratchCategoryItemBubble { background-color: ${colour[0]} !important; border-color: ${colour[2]} !important; }`,
      )
      .join("\n");
    document.head.append(style);
  }

  if (!runtime) return;
  const getJSON = runtime.getBlocksJSON.bind(runtime);
  runtime.getBlocksJSON = (...args) =>
    getJSON(...args).map((definition) => {
      const colour = palette[definition.type.split("_")[0]];
      return colour
        ? {
            ...definition,
            colour: colour[0],
            colourSecondary: colour[1],
            colourTertiary: colour[2],
          }
        : definition;
    });
  const getXML = runtime.getBlocksXML.bind(runtime);
  runtime.getBlocksXML = (...args) =>
    getXML(...args).map((category) => {
      const colour = palette[category.id];
      if (!colour) return category;
      return {
        ...category,
        xml: category.xml
          .replace(/\bcolour="[^"]*"/, `colour="${colour[0]}"`)
          .replace(
            /\bsecondaryColour="[^"]*"/,
            `secondaryColour="${colour[1]}"`,
          ),
      };
    });
}
