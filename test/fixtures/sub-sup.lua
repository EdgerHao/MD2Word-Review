-- Test fixture: the same conversion the real export chains apply before the
-- docx writer runs. Raw `<sub>`/`<sup>` tags in the Markdown become native
-- Subscript/Superscript nodes, which the docx writer can emit; left as raw
-- HTML they would be dropped and the digits would lose their offset.
local function convert(inlines)
  local out, i = {}, 1
  while i <= #inlines do
    local el = inlines[i]
    if el.t == "RawInline" and el.format == "html" then
      local tag = el.text:match("^<(%a+)>$") -- Lua patterns have no alternation: match the name, then test it
      if tag == "sub" or tag == "sup" then
        local closing = "</" .. tag .. ">"
        local j, inner = i + 1, {}
        while j <= #inlines and not (inlines[j].t == "RawInline"
              and inlines[j].format == "html" and inlines[j].text == closing) do
          inner[#inner + 1] = inlines[j]
          j = j + 1
        end
        if j <= #inlines then
          out[#out + 1] = (tag == "sub") and pandoc.Subscript(inner) or pandoc.Superscript(inner)
          i = j + 1
        else
          out[#out + 1] = el
          i = i + 1
        end
      else
        out[#out + 1] = el
        i = i + 1
      end
    else
      out[#out + 1] = el
      i = i + 1
    end
  end
  return out
end

function Inlines(inlines)
  return convert(inlines)
end
