import { PRESET_AVATAR_IDS } from '../../shared/presetAvatarIds';
import aria from '../../../resources/olume-avatars/notionists-aria.png';
import milo from '../../../resources/olume-avatars/notionists-milo.png';
import nova from '../../../resources/olume-avatars/notionists-nova.png';
import leo from '../../../resources/olume-avatars/notionists-leo.png';
import sage from '../../../resources/olume-avatars/notionists-sage.png';
import ivy from '../../../resources/olume-avatars/notionists-ivy.png';
import felix from '../../../resources/olume-avatars/notionists-felix.png';
import luna from '../../../resources/olume-avatars/notionists-luna.png';
import theo from '../../../resources/olume-avatars/notionists-theo.png';
import zoe from '../../../resources/olume-avatars/notionists-zoe.png';
import kai from '../../../resources/olume-avatars/notionists-kai.png';
import maya from '../../../resources/olume-avatars/notionists-maya.png';
import orion from '../../../resources/olume-avatars/notionists-orion.png';
import wren from '../../../resources/olume-avatars/notionists-wren.png';
import ezra from '../../../resources/olume-avatars/notionists-ezra.png';
import iris from '../../../resources/olume-avatars/notionists-iris.png';
import ronan from '../../../resources/olume-avatars/notionists-ronan.png';
import cleo from '../../../resources/olume-avatars/notionists-cleo.png';
import silas from '../../../resources/olume-avatars/notionists-silas.png';
import hazel from '../../../resources/olume-avatars/notionists-hazel.png';
import jasper from '../../../resources/olume-avatars/notionists-jasper.png';
import lena from '../../../resources/olume-avatars/notionists-lena.png';
import amir from '../../../resources/olume-avatars/notionists-amir.png';
import nadia from '../../../resources/olume-avatars/notionists-nadia.png';
import bruno from '../../../resources/olume-avatars/notionists-bruno.png';
import suki from '../../../resources/olume-avatars/notionists-suki.png';
import oscar from '../../../resources/olume-avatars/notionists-oscar.png';
import freya from '../../../resources/olume-avatars/notionists-freya.png';
import dante from '../../../resources/olume-avatars/notionists-dante.png';
import vera from '../../../resources/olume-avatars/notionists-vera.png';

const images: Record<(typeof PRESET_AVATAR_IDS)[number], string> = {
  'notionists-aria': aria,
  'notionists-milo': milo,
  'notionists-nova': nova,
  'notionists-leo': leo,
  'notionists-sage': sage,
  'notionists-ivy': ivy,
  'notionists-felix': felix,
  'notionists-luna': luna,
  'notionists-theo': theo,
  'notionists-zoe': zoe,
  'notionists-kai': kai,
  'notionists-maya': maya,
  'notionists-orion': orion,
  'notionists-wren': wren,
  'notionists-ezra': ezra,
  'notionists-iris': iris,
  'notionists-ronan': ronan,
  'notionists-cleo': cleo,
  'notionists-silas': silas,
  'notionists-hazel': hazel,
  'notionists-jasper': jasper,
  'notionists-lena': lena,
  'notionists-amir': amir,
  'notionists-nadia': nadia,
  'notionists-bruno': bruno,
  'notionists-suki': suki,
  'notionists-oscar': oscar,
  'notionists-freya': freya,
  'notionists-dante': dante,
  'notionists-vera': vera,
};

/** 与主进程共用固定顺序，图片随应用提供，不请求外部头像服务。 */
export const PRESET_AVATAR_URLS = PRESET_AVATAR_IDS.map((id) => images[id]);

export const presetAvatarPreview = (id: (typeof PRESET_AVATAR_IDS)[number]): string => images[id];
